import asyncio
import base64
import json
import os
import re
import shutil
import struct
import threading
import time
from collections import defaultdict
from datetime import datetime
from pathlib import Path

import decky


class Plugin:
    MAX_DISCOVERED_EXES = 5000
    MAX_ARTWORK_PREVIEW_BYTES = 3 * 1024 * 1024
    ARTWORK_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif")
    SIZE_CACHE_TTL_SECONDS = 6 * 60 * 60
    MAX_BACKUPS = 20
    NON_STEAM_APPID_BIT = 0x80000000
    ARTWORK_STEM_RE = re.compile(r"^(\d+)(?:p|_hero|_logo|_icon)?$", re.IGNORECASE)

    def __init__(self):
        self._init_runtime_state()

    def _init_runtime_state(self):
        self._scan_state_lock = threading.Lock()
        self._size_cache_lock = threading.Lock()
        self._active_scan_event = None
        self._active_scan_task = None
        self._scan_sequence = 0
        self._last_scan_result = None
        self._last_scan_result_id = 0
        self._last_scan_error = None
        now = time.time()
        self._scan_state = {
            "active": False,
            "scanId": 0,
            "currentFolder": "",
            "rootFolder": "",
            "visitedFolders": 0,
            "foundExes": 0,
            "phase": "idle",
            "phaseDetail": "",
            "startedAt": now,
            "phaseStartedAt": now,
            "lastUpdateAt": now,
            "stopRequested": False,
            "resultReady": False,
            "resultError": None,
        }

    def _user_home(self) -> str:
        raw = str(getattr(decky, "DECKY_USER_HOME", "") or "").strip()
        if not raw:
            raw = os.path.expanduser("~") or "/home/deck"
        return self._canonical_path(raw) or "/home/deck"

    def _settings_file(self) -> Path:
        return Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / "settings.json"

    def _load_settings(self):
        user_home = self._user_home()
        defaults = {
            "watchedFolders": [],
            "ignoredExecutables": [],
            "defaultCompatTool": "",
            "autoAddCollectionId": "",
            "cleanArtworkOnDelete": True,
            "userHome": user_home,
        }
        path = self._settings_file()
        if not path.exists():
            return defaults

        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            raw_folders = data.get("watchedFolders")
            if not isinstance(raw_folders, list):
                # v0.7 and earlier migration
                legacy = str(data.get("watchedFolder", "")).strip()
                raw_folders = [legacy] if legacy else []
            watched_folders = []
            for value in raw_folders:
                value = str(value or "").strip()
                if value and value not in watched_folders:
                    watched_folders.append(value)

            clean_art = data.get("cleanArtworkOnDelete")
            if not isinstance(clean_art, bool):
                clean_art = True

            return {
                "watchedFolders": watched_folders,
                "ignoredExecutables": [],
                "defaultCompatTool": str(data.get("defaultCompatTool", defaults["defaultCompatTool"]) or ""),
                "autoAddCollectionId": str(data.get("autoAddCollectionId", "") or ""),
                "cleanArtworkOnDelete": clean_art,
                "userHome": user_home,
            }
        except Exception as exc:
            decky.logger.exception("Failed reading Library Doctor settings: %s", exc)
            return defaults

    def _protected_delete_paths(self):
        user_home = self._user_home()
        protected = {
            "/",
            "/home",
            "/home/deck",
            user_home,
            str(Path(user_home).parent),
            "/run",
            "/run/media",
            "/run/media/deck",
            "/mnt",
            "/media",
        }
        for folder in self._load_settings().get("watchedFolders", []):
            canonical = self._canonical_path(folder)
            if canonical:
                protected.add(canonical)
            lexical = self._scan_path(folder)
            if lexical:
                protected.add(lexical)
        return protected

    def _validate_delete_target(self, target_path: str, exe_path: str = ""):
        target = self._canonical_path(target_path)
        exe = self._canonical_path(exe_path) if exe_path else ""
        if not target or not os.path.isabs(target):
            return False, "Deletion target must be an absolute path.", target
        if target in self._protected_delete_paths():
            return False, "Protected/root folder cannot be deleted.", target
        p = Path(target)
        # Refuse dangerously shallow paths such as /home/foo or /run/media/card.
        if len(p.parts) < 4:
            return False, "Deletion target is too close to a filesystem root.", target
        storage = self._storage_root(target)
        if storage and target == self._canonical_path(storage):
            return False, "Storage root cannot be deleted.", target
        if exe:
            try:
                Path(exe).relative_to(Path(target))
            except ValueError:
                return False, "Executable is outside the selected deletion folder.", target
        return True, "", target

    def _suggest_delete_path(self, exe: str, start_dir: str, watched_paths):
        """Infer the best delete folder for a shortcut executable."""
        matching = []
        for watched_path in watched_paths:
            try:
                Path(exe).relative_to(watched_path)
                matching.append(watched_path)
            except (ValueError, OSError):
                continue

        # Prefer the longest matching watched folder so nested scan roots behave predictably.
        for watched_path in sorted(matching, key=lambda value: len(str(value)), reverse=True):
            root, _confidence = self._infer_game_root(exe, watched_path)
            if root:
                return self._canonical_path(root)

        start = self._canonical_path(start_dir) if start_dir else ""
        if start:
            try:
                Path(exe).relative_to(Path(start))
                return start
            except ValueError:
                pass

        return str(Path(exe).parent) if exe else ""

    def _overlapping_shortcut_app_ids(self, target_path: str, all_items, exclude_app_id=None):
        """Return non-utility shortcut AppIDs whose executable lives inside target_path."""
        if not target_path:
            return []
        target = Path(self._canonical_path(target_path))
        overlapping = set()
        for item in all_items:
            if item.get("utilityShortcut"):
                continue
            app_id = item.get("appId")
            if app_id is None:
                continue
            if exclude_app_id is not None and int(app_id) == int(exclude_app_id):
                continue
            item_exe = self._canonical_path(item.get("exe", ""))
            if not item_exe:
                continue
            try:
                Path(item_exe).relative_to(target)
                overlapping.add(int(app_id))
            except (ValueError, OSError):
                continue
        return sorted(overlapping)

    def _prepare_collection_cleanup_sync(self, app_ids):
        wanted_ids = set()
        if isinstance(app_ids, list):
            for value in app_ids:
                try:
                    n = int(value)
                    if n != 0:
                        wanted_ids.add(n & 0xFFFFFFFF)
                except (TypeError, ValueError):
                    continue

        if not wanted_ids:
            return {"entries": [], "totalBytes": 0, "calculatedAt": int(time.time() * 1000)}

        all_items = self._read_all_shortcuts(include_artwork=False)
        matched = [
            item
            for item in all_items
            if item.get("appId") is not None
            and (int(item["appId"]) & 0xFFFFFFFF) in wanted_ids
            and not item.get("utilityShortcut")
        ]
        if not matched:
            return {"entries": [], "totalBytes": 0, "calculatedAt": int(time.time() * 1000)}

        settings = self._load_settings()
        watched_paths = [
            Path(self._canonical_path(str(value)))
            for value in settings.get("watchedFolders", [])
            if value
        ]

        now = time.time()
        entries = []
        counted_roots = {}
        with self._size_cache_lock:
            cache = self._load_size_cache()
            cache_entries = cache.setdefault("entries", {})
            cache_changed = False

            for item in matched:
                exe = self._canonical_path(item.get("exe", ""))
                suggested = self._suggest_delete_path(exe, item.get("startDir", ""), watched_paths)
                ok, reason, delete_path = self._validate_delete_target(suggested, exe)
                exists = bool(delete_path and os.path.isdir(delete_path))
                size_bytes = 0
                used_cache = False
                if ok and exists:
                    size_bytes, _checked_at, used_cache, changed = self._get_cached_folder_size(
                        delete_path,
                        cache_entries,
                        now,
                        force=False,
                    )
                    if changed:
                        cache_changed = True
                    counted_roots.setdefault(delete_path, size_bytes)

                overlapping = (
                    self._overlapping_shortcut_app_ids(delete_path, all_items, exclude_app_id=item["appId"])
                    if delete_path
                    else []
                )
                entries.append({
                    "appId": int(item["appId"]),
                    "name": item.get("name", "Unnamed shortcut"),
                    "exe": exe or item.get("exe", ""),
                    "startDir": item.get("startDir", ""),
                    "deletePath": delete_path,
                    "canDelete": bool(ok),
                    "exists": exists,
                    "reason": reason,
                    "sizeBytes": size_bytes,
                    "cached": used_cache,
                    "overlappingAppIds": overlapping,
                })

            if cache_changed:
                try:
                    self._save_size_cache(cache)
                except Exception as exc:
                    decky.logger.warning("Could not save folder-size cache: %s", exc)

        entries.sort(key=lambda entry: (entry["name"].lower(), entry["exe"].lower()))
        return {
            "entries": entries,
            "totalBytes": sum(counted_roots.values()),
            "calculatedAt": int(now * 1000),
        }

    async def prepare_collection_cleanup(self, app_ids):
        return await asyncio.to_thread(self._prepare_collection_cleanup_sync, app_ids)

    def _adjust_delete_path_sync(self, current_path: str, exe_path: str, direction: str, app_id=None):
        current = Path(self._canonical_path(current_path))
        exe = Path(self._canonical_path(exe_path))
        candidate = current
        if direction == "wider":
            parent = current.parent
            if parent != current:
                candidate = parent
        elif direction == "narrower":
            try:
                rel = exe.relative_to(current)
                # Walk one level toward the executable, but never select the executable itself.
                if len(rel.parts) > 1:
                    candidate = current / rel.parts[0]
            except ValueError:
                pass

        ok, reason, normalized = self._validate_delete_target(str(candidate), str(exe))
        exists = bool(normalized and os.path.isdir(normalized))
        size_bytes = 0
        used_cache = False
        now = time.time()
        if ok and exists:
            with self._size_cache_lock:
                cache = self._load_size_cache()
                cache_entries = cache.setdefault("entries", {})
                size_bytes, _checked_at, used_cache, changed = self._get_cached_folder_size(
                    normalized,
                    cache_entries,
                    now,
                    force=False,
                )
                if changed:
                    try:
                        self._save_size_cache(cache)
                    except Exception as exc:
                        decky.logger.warning("Could not save folder-size cache: %s", exc)

        all_items = self._read_all_shortcuts(include_artwork=False)
        exclude_id = int(app_id) & 0xFFFFFFFF if app_id is not None else None
        overlapping = (
            self._overlapping_shortcut_app_ids(normalized, all_items, exclude_app_id=exclude_id)
            if normalized
            else []
        )
        return {
            "deletePath": normalized,
            "canDelete": bool(ok),
            "exists": exists,
            "reason": reason,
            "sizeBytes": size_bytes,
            "cached": used_cache,
            "overlappingAppIds": overlapping,
        }

    async def adjust_delete_path(self, current_path: str, exe_path: str, direction: str, app_id=None):
        return await asyncio.to_thread(self._adjust_delete_path_sync, current_path, exe_path, direction, app_id)

    def _get_folder_delete_info_sync(self, folder_path: str, exe_path: str = ""):
        ok, reason, normalized = self._validate_delete_target(folder_path, exe_path)
        exists = bool(normalized and os.path.isdir(normalized))
        size_bytes = 0
        used_cache = False
        now = time.time()
        if ok and exists:
            with self._size_cache_lock:
                cache = self._load_size_cache()
                cache_entries = cache.setdefault("entries", {})
                size_bytes, _checked_at, used_cache, changed = self._get_cached_folder_size(
                    normalized,
                    cache_entries,
                    now,
                    force=False,
                )
                if changed:
                    try:
                        self._save_size_cache(cache)
                    except Exception as exc:
                        decky.logger.warning("Could not save folder-size cache: %s", exc)

        all_items = self._read_all_shortcuts(include_artwork=False)
        overlapping = self._overlapping_shortcut_app_ids(normalized, all_items) if normalized else []
        return {
            "deletePath": normalized,
            "canDelete": bool(ok and exists),
            "exists": exists,
            "reason": reason or ("" if exists else "Folder is missing."),
            "sizeBytes": size_bytes,
            "cached": used_cache,
            "overlappingAppIds": overlapping,
        }

    async def get_folder_delete_info(self, folder_path: str, exe_path: str = ""):
        return await asyncio.to_thread(self._get_folder_delete_info_sync, folder_path, exe_path)

    def _delete_game_directory_sync(self, target_path: str, exe_path: str):
        ok, reason, target = self._validate_delete_target(target_path, exe_path)
        if not ok:
            return {"success": False, "error": reason, "path": target}
        p = Path(target)
        if not p.exists():
            self._invalidate_size_cache([target])
            self._invalidate_scan_index([target])
            return {"success": True, "path": target, "alreadyMissing": True}
        if not p.is_dir():
            return {"success": False, "error": "Deletion target is not a directory.", "path": target}
        try:
            shutil.rmtree(p)
            self._invalidate_size_cache([target])
            self._invalidate_scan_index([target])
            return {"success": True, "path": target, "alreadyMissing": False}
        except Exception as exc:
            decky.logger.exception("Failed deleting game directory %s: %s", target, exc)
            return {"success": False, "error": str(exc), "path": target}

    async def delete_game_directory(self, target_path: str, exe_path: str = ""):
        return await asyncio.to_thread(self._delete_game_directory_sync, target_path, exe_path)

    async def get_settings(self):
        return self._load_settings()

    async def save_settings(
        self,
        watched_folders,
        ignored_executables=None,
        default_compat_tool: str = "",
        auto_add_collection_id: str = "",
        clean_artwork_on_delete: bool = True,
    ):
        if not isinstance(watched_folders, list):
            watched_folders = []
        cleaned = []
        for value in watched_folders:
            value = str(value or "").strip()
            if value and value not in cleaned:
                cleaned.append(value)

        settings = {
            "watchedFolders": cleaned,
            "ignoredExecutables": [],
            "defaultCompatTool": str(default_compat_tool or ""),
            "autoAddCollectionId": str(auto_add_collection_id or ""),
            "cleanArtworkOnDelete": bool(clean_artwork_on_delete),
        }
        path = self._settings_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
        return {**settings, "userHome": self._user_home()}

    def _steam_userdata_root(self) -> Path:
        return Path(self._user_home()) / ".local" / "share" / "Steam" / "userdata"

    def _candidate_shortcuts_files(self):
        root = self._steam_userdata_root()
        if not root.exists():
            return []

        candidates = []
        for child in root.iterdir():
            if not child.is_dir():
                continue
            p = child / "config" / "shortcuts.vdf"
            if p.exists():
                candidates.append(p)
        return candidates

    def _normalize_exe(self, value: str) -> str:
        value = (value or "").strip()
        if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
            value = value[1:-1]
        value = os.path.expanduser(os.path.expandvars(value))
        return os.path.normpath(value) if value else value

    def _canonical_path(self, value: str) -> str:
        normalized = self._normalize_exe(value)
        if not normalized:
            return ""
        try:
            return os.path.realpath(normalized)
        except Exception:
            return normalized

    def _scan_path(self, value: str) -> str:
        """Normalize a watched/discovered path without resolving symlinks.

        Discovery must stay inside the folder the user actually selected. Using
        realpath() on the watched root can silently redirect a lexical path into
        another Steam/library tree and makes scan scope difficult to reason about.
        """
        value = str(value or "").strip()
        if len(value) >= 2 and value[0] == value[-1] == '"':
            value = value[1:-1]
        value = os.path.expanduser(os.path.expandvars(value))
        return os.path.abspath(os.path.normpath(value)) if value else ""

    def _is_utility_shortcut(self, name: str, exe: str, launch_options: str) -> bool:
        """Hide obvious desktop applications/generic launchers from cleanup views.

        They remain part of the total shortcut count and are never deleted automatically.
        """
        lname = (name or "").strip().lower()
        lex = self._canonical_path(exe).lower()
        lopts = (launch_options or "").strip().lower()
        base = os.path.basename(lex)

        # Generic application launchers create false duplicate groups because many apps
        # share the same executable and differ only in LaunchOptions.
        if base in {"flatpak", "snap", "xdg-open"}:
            return True
        if base == "flatpak" or ("flatpak" in lex and lopts.startswith("run ")):
            return True

        browser_tokens = (
            "google chrome",
            "chrome",
            "chromium",
            "microsoft edge",
            "firefox",
            "brave",
            "vivaldi",
            "opera",
        )
        if any(token in lname for token in browser_tokens):
            return True
        if any(token in base for token in ("chrome", "chromium", "firefox", "brave", "vivaldi", "opera")):
            return True

        # Steam/SteamOS desktop helper shortcuts are useful applications, not games.
        # Hiding them prevents noisy Missing/Duplicate groups when their launch paths
        # change across SteamOS updates.
        desktop_shortcut_tokens = (
            "nested desktop",
            "nested desktop mode",
            "return to gaming mode",
        )
        if any(token in lname for token in desktop_shortcut_tokens):
            return True
        return False

    def _is_non_game_executable(self, path: Path) -> bool:
        """Filter helper/setup/runtime executables from EXE discovery.

        This intentionally uses conservative filename rules only. Directory names are
        not used so a game installed under folders such as 'setup' or 'tools' is not
        accidentally hidden.
        """
        stem = path.stem.strip().lower().replace("-", "_")
        compact = stem.replace(" ", "").replace("_", "")

        exact = {
            "python",
            "pythonw",
            "zsync",
            "setup",
            "install",
            "installer",
            "uninstall",
            "uninstaller",
            "notification",
            "payload",
            "exprotocol",
            "unitycrashhandler",
            "unitycrashhandler32",
            "unitycrashhandler64",
            "crashpadhandler",
            "crashreportclient",
            "dxsetup",
            "vcredist",
            "vcredistx86",
            "vcredistx64",
        }
        if compact in exact:
            return True

        prefixes = (
            "python",
            "zsync",
            "setup",
            "uninstall",
            "unins",
            "notification",
            "unitycrashhandler",
            "payload",
            "exprotocol",
            "vcredist",
            "vc_redist",
            "crashpadhandler",
        )
        return any(stem.startswith(prefix) or compact.startswith(prefix.replace("_", "")) for prefix in prefixes)

    def _infer_game_root(self, exe_path: str, watched_folder: Path):
        """Infer one game's root using path structure only.

        Do not inspect directory contents here. Older builds called iterdir()/stat
        repeatedly while evaluating every EXE, which could stall indefinitely on
        large/removable libraries. The watched-folder layout is enough for grouping:
        /Games/GameName/... and /Games/H/GameName/... are both handled.
        """
        try:
            watched = Path(os.path.normpath(str(watched_folder)))
            exe = Path(os.path.normpath(exe_path))
            rel = exe.relative_to(watched)
        except (ValueError, OSError):
            return None, None

        parts = rel.parts
        if not parts:
            return None, None
        if len(parts) == 1:
            return str(watched), "fallback"

        common_internal_dirs = {
            "binaries",
            "binary",
            "bin",
            "engine",
            "content",
            "data",
            "win64",
            "win32",
            "x64",
            "x86",
            "game",
            "redist",
            "tools",
        }
        first = parts[0]
        if first.lower() in common_internal_dirs:
            return str(watched), "fallback"

        # Alphabet/number bucket layout: /Games/H/GameName/...
        if len(parts) >= 3 and len(first) == 1 and first.isalnum():
            return str(watched / first / parts[1]), "fallback"

        return str(watched / first), "fallback"

    def _registered_game_roots(self, registered_exes, watched_folder: Path):
        roots = set()
        watched_lex = self._scan_path(str(watched_folder))
        watched_canon = self._canonical_path(str(watched_folder))
        watched_candidates = []
        if watched_lex:
            watched_candidates.append((Path(watched_lex), watched_lex))
        if watched_canon and watched_canon != watched_lex:
            watched_candidates.append((Path(watched_canon), watched_canon))

        for exe in registered_exes:
            if not exe:
                continue
            exe_lex = self._scan_path(exe)
            exe_canon = self._canonical_path(exe)
            for wf_path, wf_str in watched_candidates:
                for exe_str in (exe_lex, exe_canon):
                    if not exe_str:
                        continue
                    root, _confidence = self._infer_game_root(exe_str, wf_path)
                    if not root:
                        continue
                    scanned_root = self._scan_path(root)
                    if scanned_root and scanned_root != wf_str:
                        roots.add(scanned_root)
                        canon_root = self._canonical_path(scanned_root)
                        if canon_root and canon_root != watched_canon:
                            roots.add(canon_root)
        return roots

    def _game_candidate_score(self, path: Path):
        """Heuristic game-likelihood score for discovered EXEs (0-100)."""
        score = 50
        stem = path.stem.lower()
        lpath = str(path).lower()

        strong_tokens = ("game", "win64", "shipping", "binaries", "x64")
        weak_tokens = ("launcher", "client", "start")
        helper_tokens = ("helper", "service", "updater", "update", "patcher", "bootstrap", "diagnostic", "report")

        if any(t in lpath for t in ("/binaries/win64/", "\\binaries\\win64\\")):
            score += 25
        if stem.endswith("-win64-shipping") or stem.endswith("_win64_shipping"):
            score += 25
        elif any(t in stem for t in strong_tokens):
            score += 10
        if any(t in stem for t in weak_tokens):
            score += 2
        if any(t in stem for t in helper_tokens):
            score -= 25

        # Do not stat every discovered executable here. On Downloads/removable
        # trees a single problematic file can block the scanner and make even
        # cancellation appear hung. Filename/path heuristics are intentionally
        # used alone during discovery; no file metadata is required.

        score = max(0, min(100, score))
        label = "high" if score >= 70 else "medium" if score >= 45 else "low"
        return score, label

    def _storage_root(self, exe_path: str):
        prefix = "/run/media/"
        if not exe_path.startswith(prefix):
            return None

        parts = Path(exe_path).parts
        if len(parts) >= 5 and parts[1:3] == ("run", "media") and parts[3] == "deck":
            return str(Path(*parts[:5]))
        if len(parts) >= 4 and parts[1:3] == ("run", "media"):
            return str(Path(*parts[:4]))
        return None

    def _status_for_exe(self, exe_path: str):
        if not exe_path:
            return "invalid", None
        if os.path.exists(exe_path):
            return "healthy", None
        storage_root = self._storage_root(exe_path)
        if storage_root and not os.path.exists(storage_root):
            return "storage_offline", storage_root
        return "missing", storage_root

    def _parse_binary_vdf(self, path: Path):
        data = path.read_bytes()
        pos = 0

        def read_cstr():
            nonlocal pos
            end = data.find(b"\x00", pos)
            if end < 0:
                raise ValueError("Invalid VDF: unterminated string")
            value = data[pos:end].decode("utf-8", errors="replace")
            pos = end + 1
            return value

        def need(n):
            if pos + n > len(data):
                raise ValueError("Invalid VDF: unexpected EOF")

        def parse_object():
            nonlocal pos
            obj = {}
            while pos < len(data):
                type_byte = data[pos]
                pos += 1
                if type_byte == 0x08:
                    break
                key = read_cstr()
                if type_byte == 0x00:
                    obj[key] = parse_object()
                elif type_byte == 0x01:
                    obj[key] = read_cstr()
                elif type_byte in (0x02, 0x04):
                    need(4)
                    obj[key] = struct.unpack_from("<I", data, pos)[0]
                    pos += 4
                elif type_byte == 0x03:
                    need(4)
                    obj[key] = struct.unpack_from("<f", data, pos)[0]
                    pos += 4
                elif type_byte == 0x05:
                    chars = bytearray()
                    while True:
                        need(2)
                        pair = data[pos:pos + 2]
                        pos += 2
                        if pair == b"\x00\x00":
                            break
                        chars.extend(pair)
                    obj[key] = chars.decode("utf-16-le", errors="replace")
                elif type_byte == 0x06:
                    need(4)
                    obj[key] = data[pos:pos + 4]
                    pos += 4
                elif type_byte == 0x07:
                    need(8)
                    obj[key] = struct.unpack_from("<Q", data, pos)[0]
                    pos += 8
                elif type_byte == 0x0A:
                    need(8)
                    obj[key] = struct.unpack_from("<q", data, pos)[0]
                    pos += 8
                else:
                    raise ValueError(f"Unsupported VDF type 0x{type_byte:02x} at offset {pos - 1}")
            return obj

        return parse_object()

    def _find_artwork_file(self, grid_dir: Path, stem: str):
        for ext in self.ARTWORK_EXTENSIONS:
            candidate = grid_dir / f"{stem}{ext}"
            if candidate.exists() and candidate.is_file():
                return candidate
        return None

    def _grid_stem_index(self, grid_dir: Path):
        """Read grid directory once and return available lowercased artwork stems."""
        stems = set()
        if not grid_dir.exists() or not grid_dir.is_dir():
            return stems
        ext_set = set(self.ARTWORK_EXTENSIONS)
        try:
            with os.scandir(grid_dir) as entries:
                for entry in entries:
                    try:
                        if not entry.is_file(follow_symlinks=True):
                            continue
                        stem, ext = os.path.splitext(entry.name)
                        if ext.lower() in ext_set:
                            stems.add(stem.lower())
                    except OSError:
                        continue
        except (OSError, PermissionError):
            pass
        return stems

    def _artwork_summary(self, appid, grid_stems):
        empty = {
            "capsule": False,
            "wide": False,
            "hero": False,
            "logo": False,
            "icon": False,
            "count": 0,
        }
        if not isinstance(appid, int) or not grid_stems:
            return empty

        appid_text = str(appid & 0xFFFFFFFF)
        slots = {
            "capsule": f"{appid_text}p" in grid_stems,
            "wide": appid_text in grid_stems,
            "hero": f"{appid_text}_hero" in grid_stems,
            "logo": f"{appid_text}_logo" in grid_stems,
            "icon": f"{appid_text}_icon" in grid_stems,
        }
        slots["count"] = sum(1 for found in slots.values() if found)
        return slots

    def _all_grid_dirs(self):
        dirs = []
        for shortcuts in self._candidate_shortcuts_files():
            grid = shortcuts.parent / "grid"
            if grid.exists() and grid.is_dir():
                dirs.append(grid)
        return dirs

    def _mime_for_artwork(self, path: Path):
        ext = path.suffix.lower()
        return {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".webp": "image/webp",
            ".gif": "image/gif",
        }.get(ext, "application/octet-stream")

    async def get_artwork_preview(self, app_id: int):
        try:
            appid = int(app_id) & 0xFFFFFFFF
        except Exception:
            return {"items": [], "error": "Invalid AppID"}

        preferred = [
            ("capsule", f"{appid}p"),
            ("wide", str(appid)),
            ("hero", f"{appid}_hero"),
            ("logo", f"{appid}_logo"),
            ("icon", f"{appid}_icon"),
        ]
        items = []
        seen = set()
        for grid_dir in self._all_grid_dirs():
            for slot, stem in preferred:
                artwork = self._find_artwork_file(grid_dir, stem)
                if not artwork or str(artwork) in seen:
                    continue
                seen.add(str(artwork))
                try:
                    size = artwork.stat().st_size
                    entry = {"found": True, "slot": slot, "fileName": artwork.name, "size": size}
                    if size <= self.MAX_ARTWORK_PREVIEW_BYTES:
                        encoded = base64.b64encode(artwork.read_bytes()).decode("ascii")
                        entry["tooLarge"] = False
                        entry["dataUrl"] = f"data:{self._mime_for_artwork(artwork)};base64,{encoded}"
                    else:
                        entry["tooLarge"] = True
                    items.append(entry)
                    if len(items) >= 2:
                        return {"items": items}
                except Exception as exc:
                    decky.logger.warning("Artwork read failed for %s: %s", artwork, exc)
        return {"items": items}

    def _read_shortcuts(self, path: Path, include_artwork: bool = False):
        data = self._parse_binary_vdf(path)
        shortcuts = data.get("shortcuts", {})
        items = []
        if not isinstance(shortcuts, dict):
            return items

        grid_stems = self._grid_stem_index(path.parent / "grid") if include_artwork else None

        for key, sc in shortcuts.items():
            if not isinstance(sc, dict):
                continue
            lower = {str(k).lower(): v for k, v in sc.items()}
            name = str(lower.get("appname", "Unnamed shortcut"))
            exe = self._normalize_exe(str(lower.get("exe", "")))
            status, storage_root = self._status_for_exe(exe)
            appid = lower.get("appid")
            if isinstance(appid, int):
                appid &= 0xFFFFFFFF
            else:
                appid = None

            launch_options = str(lower.get("launchoptions", ""))
            utility_shortcut = self._is_utility_shortcut(name, exe, launch_options)

            entry = {
                "key": str(key),
                "appId": appid,
                "name": name,
                "exe": exe,
                "startDir": self._normalize_exe(str(lower.get("startdir", ""))),
                "launchOptions": launch_options,
                "status": status,
                "storageRoot": storage_root,
                "utilityShortcut": utility_shortcut,
                "shortcutsFile": str(path),
            }
            if include_artwork:
                entry["artwork"] = self._artwork_summary(appid, grid_stems)
            items.append(entry)
        return items

    def _read_all_shortcuts(self, include_artwork: bool = False):
        all_items = []
        for path in self._candidate_shortcuts_files():
            try:
                all_items.extend(self._read_shortcuts(path, include_artwork=include_artwork))
            except Exception as exc:
                decky.logger.exception("Failed reading %s: %s", path, exc)

        dedup = {}
        for item in all_items:
            dedup_key = (
                f"appid:{item['appId']}"
                if item.get("appId") is not None
                else f"{item['shortcutsFile']}:{item['key']}"
            )
            dedup[dedup_key] = item
        return list(dedup.values())

    def _duplicate_groups(self, items):
        groups = defaultdict(list)
        for item in items:
            if item.get("utilityShortcut"):
                continue
            canonical = self._canonical_path(item.get("exe", ""))
            if canonical:
                groups[canonical].append(item)

        result = []
        for canonical, members in groups.items():
            if len(members) < 2:
                continue
            result.append({
                "exe": canonical,
                "count": len(members),
                "items": members,
            })
        result.sort(key=lambda group: (-group["count"], group["exe"].lower()))
        return result

    def _attach_duplicate_roots(self, duplicate_groups, watched_folders):
        watched = [Path(self._canonical_path(str(x))) for x in watched_folders if x]
        for group in duplicate_groups:
            exe = group.get("exe", "")
            inferred = None
            matching = []
            for wf in watched:
                try:
                    Path(self._canonical_path(exe)).relative_to(wf)
                    matching.append(wf)
                except (ValueError, OSError):
                    continue
            for wf in sorted(matching, key=lambda x: len(str(x)), reverse=True):
                inferred, _confidence = self._infer_game_root(exe, wf)
                if inferred:
                    break
            group_root = self._canonical_path(inferred) if inferred else self._canonical_path(str(Path(exe).parent))
            group["gameRoot"] = group_root
            group["gameName"] = Path(group_root).name or Path(exe).stem

    def _check_shortcuts_present_sync(self, app_ids):
        wanted = set()
        if isinstance(app_ids, list):
            for value in app_ids:
                try:
                    wanted.add(int(value) & 0xFFFFFFFF)
                except (TypeError, ValueError):
                    continue
        if not wanted:
            return {"remaining": [], "allRemoved": True}
        items = self._read_all_shortcuts(include_artwork=False)
        present = {int(item["appId"]) & 0xFFFFFFFF for item in items if item.get("appId") is not None}
        remaining = sorted(wanted & present)
        return {"remaining": remaining, "allRemoved": len(remaining) == 0}

    async def check_shortcuts_present(self, app_ids):
        return await asyncio.to_thread(self._check_shortcuts_present_sync, app_ids)

    def _get_shortcuts_snapshot_sync(self):
        items = self._read_all_shortcuts(include_artwork=True)
        visible_items = [item for item in items if not item.get("utilityShortcut")]
        settings = self._load_settings()
        duplicate_groups = self._duplicate_groups(items)
        self._attach_duplicate_roots(duplicate_groups, settings.get("watchedFolders", []))
        return {
            "total": len(items),
            "healthy": sum(1 for x in visible_items if x["status"] == "healthy"),
            "missing": sum(1 for x in visible_items if x["status"] == "missing"),
            "storageOffline": sum(1 for x in visible_items if x["status"] == "storage_offline"),
            "invalid": sum(1 for x in visible_items if x["status"] == "invalid"),
            "filteredUtilities": sum(1 for x in items if x.get("utilityShortcut")),
            "duplicateGroups": duplicate_groups,
            "duplicateShortcuts": sum(group["count"] - 1 for group in duplicate_groups),
            "items": items,
        }

    async def get_shortcuts_snapshot(self):
        return await asyncio.to_thread(self._get_shortcuts_snapshot_sync)

    def _clean_game_name(self, path: Path, game_name: str) -> str:
        """Return a cleaner display name for Steam shortcuts when EXE filename is generic."""
        stem = path.stem.strip()
        lower = stem.lower()
        generic_exact = {
            "game", "start", "launcher", "play", "client", "main", "run",
            "win64", "win32", "x64", "x86", "shipping", "binary", "binaries",
        }
        if (
            lower in generic_exact
            or lower.endswith("-win64-shipping")
            or lower.endswith("_win64_shipping")
            or lower.endswith("-win32-shipping")
            or lower.endswith("_win32_shipping")
        ):
            cleaned_folder = str(game_name or "").strip()
            if cleaned_folder:
                return cleaned_folder
        return stem or str(game_name or "").strip() or path.name

    def _scan_index_file(self) -> Path:
        return Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / "scan_index.json"

    def _load_scan_index(self):
        path = self._scan_index_file()
        if not path.exists():
            return {"version": 1, "roots": {}}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or not isinstance(data.get("roots"), dict):
                raise ValueError("invalid scan index")
            return data
        except Exception:
            return {"version": 1, "roots": {}}

    def _save_scan_index(self, index):
        path = self._scan_index_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(index, ensure_ascii=True, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)

    def _invalidate_scan_index(self, paths):
        normalized = []
        for p in paths:
            if not p:
                continue
            s = self._scan_path(p)
            c = self._canonical_path(p)
            if s:
                normalized.append(s)
            if c and c not in normalized:
                normalized.append(c)
        if not normalized:
            return
        path = self._scan_index_file()
        if not path.exists():
            return
        index = self._load_scan_index()
        roots = index.get("roots", {})
        if not roots:
            return
        removed = False
        for key in list(roots):
            for target in normalized:
                if key == target or key.startswith(target + os.sep) or target.startswith(key + os.sep):
                    del roots[key]
                    removed = True
                    break
        if removed:
            try:
                self._save_scan_index(index)
            except Exception as exc:
                decky.logger.warning("Could not save invalidated scan index: %s", exc)

    def _is_scan_index_entry_fresh(self, cached, mtime_ns: int) -> bool:
        if mtime_ns <= 0 or not isinstance(cached, dict):
            return False
        if cached.get("mtimeNs") != mtime_ns or not isinstance(cached.get("exes"), list):
            return False
        dirs = cached.get("dirs")
        if not isinstance(dirs, dict):
            return False
        for sub_path, expected_mtime in dirs.items():
            try:
                if int(os.stat(sub_path, follow_symlinks=False).st_mtime_ns) != expected_mtime:
                    return False
            except OSError:
                return False
        return True

    def _walk_subtree_exes(self, root_dir: Path, watched_folder: Path, errors, cancel_event, update_progress, counters):
        """Walk one game subtree and return (exes, dir_mtimes)."""
        found = []
        dir_mtimes = {}
        pending = [(root_dir, 0)]
        visited_dirs = set()
        max_depth = 16
        skip_dir_names = {
            "paks",
            "movies",
            "screenshots",
            "logs",
            "log",
            "shadercache",
            "shader_cache",
            "deriveddatacache",
            "node_modules",
            "__pycache__",
            ".git",
            ".svn",
            "crashreports",
            "crashreport",
            "temp",
            "tmp",
            "windows",
            "system32",
            "syswow64",
            "winsxs",
            "programdata",
            "appdata",
            "microsoft.net",
            "assembly",
            "servicing",
            "installer",
            "fonts",
        }
        while pending and not (cancel_event is not None and cancel_event.is_set()):
            current, depth = pending.pop()
            counters["visited"] += 1
            if counters["visited"] == 1 or counters["visited"] % 16 == 0:
                update_progress(current, watched_folder)
            try:
                current_key = os.path.normcase(os.path.normpath(str(current)))
                if current_key in visited_dirs:
                    continue
                visited_dirs.add(current_key)
                try:
                    dir_mtimes[self._scan_path(str(current))] = int(os.stat(current, follow_symlinks=False).st_mtime_ns)
                except OSError:
                    pass
                with os.scandir(current) as entries:
                    for entry in entries:
                        if cancel_event is not None and cancel_event.is_set():
                            break
                        name = entry.name
                        if name.startswith("."):
                            continue
                        lname = name.lower()
                        try:
                            if entry.is_symlink():
                                continue
                            if lname.endswith(".exe"):
                                if entry.is_file(follow_symlinks=False):
                                    counters["exes"] += 1
                                    if counters["exes"] % 8 == 0:
                                        update_progress(current, watched_folder)
                                    p = Path(entry.path)
                                    if not self._is_non_game_executable(p):
                                        found.append(self._scan_path(str(p)))
                                continue
                            if lname in skip_dir_names or depth >= max_depth:
                                continue
                            if entry.is_dir(follow_symlinks=False):
                                pending.append((Path(entry.path), depth + 1))
                        except OSError as exc:
                            errors.append(f"{entry.path}: {exc}")
            except (PermissionError, FileNotFoundError, OSError) as exc:
                errors.append(f"{current}: {exc}")
        return found, dir_mtimes

    def _scan_unregistered_exes(
        self,
        registered_exes,
        settings,
        cancel_event=None,
        scan_id=None,
        force_full: bool = False,
    ):
        raw_folders = settings.get("watchedFolders", [])
        if not isinstance(raw_folders, list) or not raw_folders:
            return [], None, False, False

        registered_paths = [self._scan_path(path) for path in registered_exes if path]
        registered_canon = {self._canonical_path(path) for path in registered_exes if path}
        registered = set(registered_paths) | registered_canon
        discovered_by_path = {}
        errors = []
        truncated = False
        counters = {"visited": 0, "exes": 0}

        index = self._load_scan_index()
        index_roots = index.setdefault("roots", {})
        index_changed = False
        seen_index_roots = set()

        def update_progress(current_folder="", root_folder=""):
            if scan_id is None:
                return
            with self._scan_state_lock:
                if self._scan_state.get("scanId") != scan_id:
                    return
                now = time.time()
                if self._scan_state.get("phase") != "walking":
                    self._scan_state["phaseStartedAt"] = now
                self._scan_state.update({
                    "active": True,
                    "currentFolder": str(current_folder or ""),
                    "rootFolder": str(root_folder or self._scan_state.get("rootFolder", "")),
                    "visitedFolders": counters["visited"],
                    "foundExes": counters["exes"],
                    "phase": "walking",
                    "phaseDetail": "directory traversal",
                    "lastUpdateAt": now,
                })

        for raw_folder in raw_folders:
            if cancel_event is not None and cancel_event.is_set():
                break
            raw_folder = str(raw_folder or "").strip()
            if not raw_folder:
                continue
            folder = Path(self._scan_path(raw_folder))
            if not folder.exists():
                errors.append(f"Not found: {folder}")
                continue
            if not folder.is_dir():
                errors.append(f"Not a folder: {folder}")
                continue

            registered_game_roots = self._registered_game_roots(registered_exes, folder)
            root_path_str = self._scan_path(str(folder))
            root_canon_str = self._canonical_path(str(folder))
            update_progress(folder, folder)

            def consider_exe_path(candidate_path: str):
                nonlocal truncated
                if truncated:
                    return
                path = Path(candidate_path)
                try:
                    if os.path.commonpath([candidate_path, root_path_str]) != root_path_str:
                        errors.append(f"Out of scope skipped: {candidate_path}")
                        return
                except (ValueError, OSError):
                    return
                cand_canon = self._canonical_path(candidate_path)
                if candidate_path in registered or cand_canon in registered or candidate_path in discovered_by_path:
                    return

                inferred_root, _confidence = self._infer_game_root(candidate_path, folder)
                if inferred_root:
                    inferred_scan = self._scan_path(inferred_root)
                    inferred_canon = self._canonical_path(inferred_root)
                    if (
                        (inferred_scan and inferred_scan != root_path_str and inferred_scan in registered_game_roots)
                        or (inferred_canon and inferred_canon != root_canon_str and inferred_canon in registered_game_roots)
                    ):
                        return

                score, score_label = self._game_candidate_score(path)
                group_root = self._scan_path(inferred_root) if inferred_root else self._scan_path(str(path.parent))
                game_name = Path(group_root).name or path.stem
                discovered_by_path[candidate_path] = {
                    "name": path.name,
                    "suggestedName": self._clean_game_name(path, game_name),
                    "path": candidate_path,
                    "relativePath": os.path.relpath(candidate_path, str(folder)),
                    "rootFolder": str(folder),
                    "gameRoot": group_root,
                    "gameName": game_name,
                    "candidateScore": score,
                    "candidateLabel": score_label,
                }
                if len(discovered_by_path) >= self.MAX_DISCOVERED_EXES:
                    truncated = True

            # Collect top-level game roots (including 1-char bucket folders like /Games/H/HollowKnight)
            top_subtrees = []
            try:
                counters["visited"] += 1
                with os.scandir(folder) as top_entries:
                    for entry in top_entries:
                        if cancel_event is not None and cancel_event.is_set():
                            break
                        if entry.name.startswith(".") or entry.is_symlink():
                            continue
                        try:
                            if entry.name.lower().endswith(".exe") and entry.is_file(follow_symlinks=False):
                                counters["exes"] += 1
                                p = Path(entry.path)
                                if not self._is_non_game_executable(p):
                                    consider_exe_path(self._scan_path(str(p)))
                            elif entry.is_dir(follow_symlinks=False):
                                # 1-char alphabet bucket: expand one level so each game is cached individually
                                if len(entry.name) == 1 and entry.name.isalnum():
                                    counters["visited"] += 1
                                    try:
                                        with os.scandir(entry.path) as bucket_entries:
                                            for sub in bucket_entries:
                                                if sub.name.startswith(".") or sub.is_symlink():
                                                    continue
                                                if sub.name.lower().endswith(".exe") and sub.is_file(follow_symlinks=False):
                                                    counters["exes"] += 1
                                                    sp = Path(sub.path)
                                                    if not self._is_non_game_executable(sp):
                                                        consider_exe_path(self._scan_path(str(sp)))
                                                elif sub.is_dir(follow_symlinks=False):
                                                    top_subtrees.append(sub)
                                    except (PermissionError, FileNotFoundError, OSError) as exc:
                                        errors.append(f"{entry.path}: {exc}")
                                else:
                                    top_subtrees.append(entry)
                        except OSError as exc:
                            errors.append(f"{entry.path}: {exc}")
            except (PermissionError, FileNotFoundError, OSError) as exc:
                errors.append(f"{folder}: {exc}")

            for dir_entry in top_subtrees:
                if truncated or (cancel_event is not None and cancel_event.is_set()):
                    break
                dir_path = self._scan_path(dir_entry.path)
                seen_index_roots.add(dir_path)
                try:
                    mtime_ns = int(dir_entry.stat(follow_symlinks=False).st_mtime_ns)
                except OSError:
                    mtime_ns = -1

                cached = index_roots.get(dir_path)
                if not force_full and self._is_scan_index_entry_fresh(cached, mtime_ns):
                    counters["visited"] += 1
                    exe_list = cached["exes"]
                    counters["exes"] += len(exe_list)
                else:
                    exe_list, dir_mtimes = self._walk_subtree_exes(
                        Path(dir_path),
                        folder,
                        errors,
                        cancel_event,
                        update_progress,
                        counters,
                    )
                    if not (cancel_event is not None and cancel_event.is_set()) and mtime_ns > 0:
                        index_roots[dir_path] = {
                            "mtimeNs": mtime_ns,
                            "dirs": dir_mtimes,
                            "exes": exe_list,
                        }
                        index_changed = True

                for exe_path in exe_list:
                    consider_exe_path(exe_path)
                    if truncated:
                        break

            if truncated:
                break

        cancelled = bool(cancel_event is not None and cancel_event.is_set())
        if not cancelled and not truncated:
            for stale_key in list(index_roots):
                if stale_key not in seen_index_roots:
                    del index_roots[stale_key]
                    index_changed = True
        if index_changed and not cancelled:
            try:
                self._save_scan_index(index)
            except Exception as exc:
                decky.logger.warning("Could not save scan index: %s", exc)

        if scan_id is not None:
            with self._scan_state_lock:
                if self._scan_state.get("scanId") == scan_id:
                    now = time.time()
                    self._scan_state.update({
                        "phase": "sort_unregistered",
                        "phaseDetail": f"{len(discovered_by_path)} candidate(s)",
                        "currentFolder": "",
                        "lastUpdateAt": now,
                        "phaseStartedAt": now,
                    })
        discovered = list(discovered_by_path.values())
        discovered.sort(key=lambda item: (item["rootFolder"].lower(), item["relativePath"].lower()))
        return discovered, "; ".join(errors) if errors else None, truncated, cancelled

    def _size_cache_file(self) -> Path:
        return Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / "folder_sizes.json"

    def _load_size_cache(self):
        path = self._size_cache_file()
        if not path.exists():
            return {"version": 1, "entries": {}}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or not isinstance(data.get("entries"), dict):
                raise ValueError("invalid cache")
            return data
        except Exception:
            return {"version": 1, "entries": {}}

    def _save_size_cache(self, cache):
        path = self._size_cache_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=True, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)

    def _invalidate_size_cache(self, paths):
        normalized = [self._canonical_path(p) for p in paths if p]
        if not normalized:
            return
        with self._size_cache_lock:
            cache = self._load_size_cache()
            entries = cache.get("entries", {})
            if not entries:
                return
            removed = False
            for key in list(entries):
                for target in normalized:
                    if key == target or key.startswith(target + os.sep):
                        del entries[key]
                        removed = True
                        break
            if removed:
                try:
                    self._save_size_cache(cache)
                except Exception as exc:
                    decky.logger.warning("Could not save invalidated folder-size cache: %s", exc)

    def _folder_size_sync(self, root: str) -> int:
        total = 0
        stack = [root]
        while stack:
            current = stack.pop()
            try:
                with os.scandir(current) as entries:
                    for entry in entries:
                        try:
                            if entry.is_symlink():
                                continue
                            if entry.is_dir(follow_symlinks=False):
                                stack.append(entry.path)
                            elif entry.is_file(follow_symlinks=False):
                                total += entry.stat(follow_symlinks=False).st_size
                        except (OSError, PermissionError):
                            continue
            except (OSError, PermissionError, FileNotFoundError):
                continue
        return total

    def _get_cached_folder_size(self, root: str, cache_entries: dict, now: float, force: bool = False):
        cached = cache_entries.get(root, {})
        cache_age = now - float(cached.get("checkedAt") or 0)
        use_cache = (
            not force
            and isinstance(cached.get("sizeBytes"), int)
            and cache_age >= 0
            and cache_age < self.SIZE_CACHE_TTL_SECONDS
        )
        if use_cache:
            return int(cached["sizeBytes"]), float(cached.get("checkedAt") or now), True, False
        size_bytes = self._folder_size_sync(root)
        cache_entries[root] = {"sizeBytes": size_bytes, "checkedAt": now}
        return size_bytes, now, False, True

    def _storage_game_root(self, item, watched):
        exe = self._canonical_path(item.get("exe", ""))
        if not exe:
            return ""
        return self._suggest_delete_path(exe, item.get("startDir", ""), watched)

    def _library_storage_sync(self, force=False):
        items = [
            item
            for item in self._read_all_shortcuts(include_artwork=False)
            if not item.get("utilityShortcut") and item.get("exe")
        ]

        settings = self._load_settings()
        watched = [Path(self._canonical_path(str(value))) for value in settings.get("watchedFolders", []) if value]
        grouped = {}
        for item in items:
            root = self._storage_game_root(item, watched)
            if not root:
                continue
            group = grouped.setdefault(root, {
                "root": root,
                "name": Path(root).name or item.get("name") or "Unknown",
                "appIds": [],
                "names": [],
                "exe": item.get("exe", ""),
                "startDir": item.get("startDir", ""),
            })
            if item.get("appId") is not None:
                group["appIds"].append(int(item["appId"]))
            if item.get("name"):
                group["names"].append(str(item["name"]))

        now = time.time()
        result = []
        with self._size_cache_lock:
            cache = self._load_size_cache()
            cache_entries = cache.setdefault("entries", {})
            cache_changed = False
            for root, group in grouped.items():
                exists = os.path.isdir(root)
                ok, reason, safe_root = self._validate_delete_target(root, group["exe"])
                if exists and ok:
                    size_bytes, checked_at, use_cache, changed = self._get_cached_folder_size(
                        root,
                        cache_entries,
                        now,
                        force=force,
                    )
                    if changed:
                        cache_changed = True
                else:
                    size_bytes = 0
                    checked_at = now
                    use_cache = False
                    if not exists and root in cache_entries:
                        del cache_entries[root]
                        cache_changed = True

                names = list(dict.fromkeys(group["names"]))
                app_ids = list(dict.fromkeys(group["appIds"]))
                result.append({
                    "root": safe_root or root,
                    "name": names[0] if len(names) == 1 else group["name"],
                    "sizeBytes": size_bytes,
                    "appIds": app_ids,
                    "shortcutCount": len(app_ids),
                    "exe": self._canonical_path(group["exe"]),
                    "startDir": group["startDir"],
                    "exists": exists,
                    "canDelete": bool(ok and exists),
                    "reason": reason or ("" if exists else "Game folder is missing."),
                    "cached": bool(use_cache),
                    "storageRoot": self._storage_root(root) or "",
                    "checkedAt": int(checked_at * 1000),
                })

            live_roots = set(grouped)
            for key in list(cache_entries):
                if key not in live_roots and now - float(cache_entries[key].get("checkedAt") or 0) > 7 * 24 * 60 * 60:
                    del cache_entries[key]
                    cache_changed = True
            if cache_changed:
                try:
                    self._save_size_cache(cache)
                except Exception as exc:
                    decky.logger.warning("Could not save folder-size cache: %s", exc)

        result.sort(key=lambda item: (-item["sizeBytes"], item["name"].lower(), item["root"].lower()))
        return {
            "games": result,
            "totalBytes": sum(item["sizeBytes"] for item in result if item["exists"]),
            "calculatedAt": int(now * 1000),
            "cacheTtlSeconds": self.SIZE_CACHE_TTL_SECONDS,
        }

    async def get_library_storage(self, force: bool = False):
        return await asyncio.to_thread(self._library_storage_sync, bool(force))

    def _list_directories_sync(self, path: str):
        requested = str(path or "").strip()
        if not requested:
            requested = self._user_home()

        try:
            current = Path(os.path.realpath(os.path.expanduser(requested)))
            if not current.exists() or not current.is_dir():
                return {
                    "path": str(current),
                    "parent": str(current.parent),
                    "folders": [],
                    "error": f"Folder is not accessible: {current}",
                }

            folders = []
            try:
                entries = list(current.iterdir())
            except PermissionError:
                return {
                    "path": str(current),
                    "parent": str(current.parent),
                    "folders": [],
                    "error": f"Permission denied: {current}",
                }

            for child in entries:
                try:
                    if not child.is_dir() or child.name.startswith("."):
                        continue
                    folders.append({
                        "name": child.name,
                        "path": str(child.resolve()),
                    })
                except (OSError, PermissionError):
                    continue

            folders.sort(key=lambda item: item["name"].lower())
            return {
                "path": str(current),
                "parent": str(current.parent),
                "folders": folders[:300],
                "error": None,
            }
        except Exception as exc:
            return {
                "path": requested,
                "parent": "/",
                "folders": [],
                "error": f"Folder browser failed: {exc}",
            }

    async def list_directories(self, path: str):
        """Return browsable child folders for the in-QAM folder browser."""
        return await asyncio.to_thread(self._list_directories_sync, path)

    def _scan_shortcuts_sync(self, cancel_event=None, scan_id=None, force_full: bool = False):
        def set_phase(phase, detail="", current_folder=None, root_folder=None):
            if scan_id is None:
                return
            with self._scan_state_lock:
                if self._scan_state.get("scanId") != scan_id:
                    return
                now = time.time()
                if self._scan_state.get("phase") != phase:
                    self._scan_state["phaseStartedAt"] = now
                    decky.logger.debug("Scan #%s phase -> %s (%s)", scan_id, phase, detail)
                payload = {
                    "phase": phase,
                    "phaseDetail": str(detail or ""),
                    "lastUpdateAt": now,
                }
                if current_folder is not None:
                    payload["currentFolder"] = str(current_folder)
                if root_folder is not None:
                    payload["rootFolder"] = str(root_folder)
                self._scan_state.update(payload)

        set_phase("shortcut_files", "locating shortcuts.vdf")
        files = self._candidate_shortcuts_files()
        set_phase("read_shortcuts", f"{len(files)} shortcuts.vdf file(s)")
        all_items = []
        for path in files:
            try:
                all_items.extend(self._read_shortcuts(path, include_artwork=True))
            except Exception as exc:
                decky.logger.exception("Failed reading %s: %s", path, exc)

        set_phase("dedup_shortcuts", f"{len(all_items)} raw shortcut item(s)")
        dedup = {}
        for item in all_items:
            dedup_key = (
                f"appid:{item['appId']}"
                if item.get("appId") is not None
                else f"{item['shortcutsFile']}:{item['key']}"
            )
            dedup[dedup_key] = item

        items = list(dedup.values())
        visible_items = [item for item in items if not item.get("utilityShortcut")]
        set_phase("load_settings", f"{len(items)} unique shortcut(s)")
        settings = self._load_settings()

        set_phase("duplicate_groups", "grouping duplicate shortcuts")
        duplicate_groups = self._duplicate_groups(items)
        set_phase("duplicate_roots", f"{len(duplicate_groups)} duplicate group(s)")
        self._attach_duplicate_roots(duplicate_groups, settings.get("watchedFolders", []))

        watched_folders = [str(x) for x in settings.get("watchedFolders", []) if x]
        set_phase(
            "prepare_folder_scan",
            f"{len(watched_folders)} watched folder(s)",
            root_folder=(watched_folders[0] if watched_folders else ""),
        )
        unregistered, folder_error, truncated, scan_cancelled = self._scan_unregistered_exes(
            [item.get("exe", "") for item in items],
            settings,
            cancel_event,
            scan_id,
            force_full=force_full,
        )

        ignored = []
        set_phase("build_result", f"{len(unregistered)} unregistered")
        orphan_artwork = self._scan_orphan_artwork_sync(items)
        result = {
            "total": len(items),
            "healthy": sum(1 for x in visible_items if x["status"] == "healthy"),
            "missing": sum(1 for x in visible_items if x["status"] == "missing"),
            "storageOffline": sum(1 for x in visible_items if x["status"] == "storage_offline"),
            "invalid": sum(1 for x in visible_items if x["status"] == "invalid"),
            "filteredUtilities": sum(1 for x in items if x.get("utilityShortcut")),
            "duplicateGroups": duplicate_groups,
            "duplicateShortcuts": sum(group["count"] - 1 for group in duplicate_groups),
            "unregisteredExecutables": unregistered,
            "ignoredExecutables": ignored,
            "watchedFolders": settings.get("watchedFolders", []),
            "folderScanError": folder_error,
            "folderScanTruncated": truncated,
            "scanCancelled": scan_cancelled,
            "orphanArtwork": orphan_artwork,
            "items": items,
        }
        set_phase("returning", "scan complete")
        return result

    async def start_scan(self, force_full: bool = False):
        """Start a background scan and return immediately with its scan id."""
        cancel_event = threading.Event()
        with self._scan_state_lock:
            self._scan_sequence += 1
            scan_id = self._scan_sequence
            previous = self._active_scan_event
            if previous is not None:
                previous.set()
            self._active_scan_event = cancel_event
            now = time.time()
            self._last_scan_result = None
            self._last_scan_result_id = scan_id
            self._last_scan_error = None
            self._scan_state = {
                "active": True,
                "scanId": scan_id,
                "currentFolder": "",
                "rootFolder": "",
                "visitedFolders": 0,
                "foundExes": 0,
                "phase": "starting",
                "phaseDetail": "background scan started",
                "startedAt": now,
                "phaseStartedAt": now,
                "lastUpdateAt": now,
                "stopRequested": False,
                "resultReady": False,
                "resultError": None,
            }
        task = asyncio.create_task(self._run_scan_background(cancel_event, scan_id, bool(force_full)))
        self._active_scan_task = task
        return {"success": True, "scanId": scan_id}

    async def _run_scan_background(self, cancel_event, scan_id, force_full: bool = False):
        try:
            result = await asyncio.to_thread(self._scan_shortcuts_sync, cancel_event, scan_id, force_full)
            with self._scan_state_lock:
                if self._scan_state.get("scanId") == scan_id:
                    self._last_scan_result = result
                    self._last_scan_result_id = scan_id
                    self._last_scan_error = None
                    self._scan_state["resultReady"] = True
                    self._scan_state["resultError"] = None
                    self._scan_state["phaseDetail"] = "result ready"
                    self._scan_state["lastUpdateAt"] = time.time()
        except Exception as exc:
            decky.logger.exception("Background scan failed: %s", exc)
            with self._scan_state_lock:
                if self._scan_state.get("scanId") == scan_id:
                    self._last_scan_result = None
                    self._last_scan_result_id = scan_id
                    self._last_scan_error = str(exc)
                    self._scan_state["resultReady"] = False
                    self._scan_state["resultError"] = str(exc)
                    self._scan_state["phaseDetail"] = f"scan failed: {exc}"
                    self._scan_state["lastUpdateAt"] = time.time()
        finally:
            with self._scan_state_lock:
                if self._scan_state.get("scanId") == scan_id:
                    self._scan_state["active"] = False
                    self._scan_state["currentFolder"] = ""
                    self._scan_state["phase"] = "idle"
                    self._scan_state["lastUpdateAt"] = time.time()
                if self._active_scan_event is cancel_event:
                    self._active_scan_event = None
                if getattr(self, "_active_scan_task", None) is asyncio.current_task():
                    self._active_scan_task = None

    async def get_scan_result_json(self, scan_id):
        """Return the completed scan as one pre-serialized JSON string."""
        wanted = int(scan_id)
        with self._scan_state_lock:
            result_id = self._last_scan_result_id
            result_error = self._last_scan_error
            result = self._last_scan_result
        if result_id != wanted:
            envelope = {"ready": False, "scanId": wanted, "result": None, "error": None}
        elif result_error:
            envelope = {"ready": False, "scanId": wanted, "result": None, "error": result_error}
        elif result is None:
            envelope = {"ready": False, "scanId": wanted, "result": None, "error": None}
        else:
            envelope = {"ready": True, "scanId": wanted, "result": result, "error": None}
        try:
            return json.dumps(
                envelope,
                ensure_ascii=True,
                separators=(",", ":"),
                default=str,
            )
        except Exception as exc:
            decky.logger.exception("Scan result serialization failed: %s", exc)
            safe_error = {
                "ready": False,
                "scanId": wanted,
                "result": None,
                "error": f"Scan result serialization failed: {type(exc).__name__}: {exc!r}",
            }
            return json.dumps(safe_error, ensure_ascii=True, separators=(",", ":"), default=str)

    async def stop_scan(self):
        with self._scan_state_lock:
            event = self._active_scan_event
        if event is not None:
            event.set()
            with self._scan_state_lock:
                self._scan_state["stopRequested"] = True
                self._scan_state["phaseDetail"] = "stop requested"
                self._scan_state["lastUpdateAt"] = time.time()
        return {"success": True}

    async def get_scan_status(self):
        with self._scan_state_lock:
            state = dict(self._scan_state)
        now = time.time()
        started = float(state.get("startedAt") or now)
        phase_started = float(state.get("phaseStartedAt") or started)
        last_update = float(state.get("lastUpdateAt") or started)
        state["elapsedMs"] = max(0, int((now - started) * 1000))
        state["phaseElapsedMs"] = max(0, int((now - phase_started) * 1000))
        state["staleMs"] = max(0, int((now - last_update) * 1000))
        return state

    # --- Orphan artwork detection & cleanup ---

    def _scan_orphan_artwork_sync(self, live_items=None):
        if live_items is None:
            live_items = self._read_all_shortcuts(include_artwork=False)
        live_app_ids = {
            int(item["appId"]) & 0xFFFFFFFF
            for item in live_items
            if item.get("appId") is not None
        }
        ext_set = set(self.ARTWORK_EXTENSIONS)
        orphan_files = []
        total_bytes = 0
        for grid_dir in self._all_grid_dirs():
            try:
                with os.scandir(grid_dir) as entries:
                    for entry in entries:
                        try:
                            if entry.is_symlink() or not entry.is_file(follow_symlinks=False):
                                continue
                            stem, ext = os.path.splitext(entry.name)
                            if ext.lower() not in ext_set:
                                continue
                            m = self.ARTWORK_STEM_RE.match(stem)
                            if not m:
                                continue
                            app_id = int(m.group(1)) & 0xFFFFFFFF
                            # Only touch non-Steam shortcut AppIDs (>= 0x80000000) to protect official Steam games.
                            if app_id < self.NON_STEAM_APPID_BIT:
                                continue
                            if app_id in live_app_ids:
                                continue
                            size_bytes = entry.stat(follow_symlinks=False).st_size
                            total_bytes += size_bytes
                            orphan_files.append({
                                "path": self._canonical_path(entry.path),
                                "name": entry.name,
                                "appId": app_id,
                                "sizeBytes": size_bytes,
                            })
                        except OSError:
                            continue
            except (OSError, PermissionError):
                continue

        orphan_files.sort(key=lambda item: (-item["sizeBytes"], item["name"].lower()))
        return {
            "count": len(orphan_files),
            "totalBytes": total_bytes,
            "files": orphan_files,
        }

    async def scan_orphan_artwork(self):
        return await asyncio.to_thread(self._scan_orphan_artwork_sync, None)

    def _delete_orphan_artwork_sync(self, paths):
        if not isinstance(paths, list) or not paths:
            return {"deleted": 0, "freedBytes": 0, "failed": 0}
        allowed_grids = {self._canonical_path(str(g)) for g in self._all_grid_dirs()}
        ext_set = set(self.ARTWORK_EXTENSIONS)
        deleted = 0
        freed = 0
        failed = 0
        for raw_path in paths:
            target = self._canonical_path(str(raw_path or ""))
            if not target:
                continue
            p = Path(target)
            parent = self._canonical_path(str(p.parent))
            m = self.ARTWORK_STEM_RE.match(p.stem)
            if (
                parent not in allowed_grids
                or p.suffix.lower() not in ext_set
                or not m
                or (int(m.group(1)) & 0xFFFFFFFF) < self.NON_STEAM_APPID_BIT
            ):
                failed += 1
                continue
            try:
                if p.exists() and p.is_file():
                    sz = p.stat().st_size
                    p.unlink()
                    deleted += 1
                    freed += sz
            except OSError:
                failed += 1
        return {"deleted": deleted, "freedBytes": freed, "failed": failed}

    async def delete_orphan_artwork(self, paths):
        return await asyncio.to_thread(self._delete_orphan_artwork_sync, paths)

    def _delete_artwork_for_app_ids_sync(self, app_ids):
        wanted = set()
        if isinstance(app_ids, list):
            for value in app_ids:
                try:
                    n = int(value) & 0xFFFFFFFF
                    if n >= self.NON_STEAM_APPID_BIT:
                        wanted.add(n)
                except (TypeError, ValueError):
                    continue
        if not wanted:
            return {"deleted": 0, "freedBytes": 0}

        deleted = 0
        freed = 0
        for grid_dir in self._all_grid_dirs():
            for app_id in wanted:
                for stem in (f"{app_id}p", str(app_id), f"{app_id}_hero", f"{app_id}_logo", f"{app_id}_icon"):
                    artwork = self._find_artwork_file(grid_dir, stem)
                    if artwork:
                        try:
                            sz = artwork.stat().st_size
                            artwork.unlink()
                            deleted += 1
                            freed += sz
                        except OSError:
                            continue
        return {"deleted": deleted, "freedBytes": freed}

    async def delete_artwork_for_app_ids(self, app_ids):
        return await asyncio.to_thread(self._delete_artwork_for_app_ids_sync, app_ids)

    # --- Backup, rotation, and live restore ---

    def _backups_dir(self) -> Path:
        return Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / "backups"

    def _rotate_backups(self, backup_dir: Path):
        if not backup_dir.exists():
            return
        files = sorted(
            [p for p in backup_dir.glob("shortcuts_*.vdf") if p.is_file()],
            key=lambda p: (p.stat().st_mtime, p.name),
            reverse=True,
        )
        for old in files[self.MAX_BACKUPS:]:
            try:
                old.unlink()
            except OSError:
                pass

    async def backup_shortcuts(self):
        files = self._candidate_shortcuts_files()
        if not files:
            return {"success": False, "files": [], "error": "shortcuts.vdf not found"}

        backup_dir = self._backups_dir()
        backup_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        created = []
        for i, src in enumerate(files, start=1):
            suffix = "" if len(files) == 1 else f"_{i}"
            dst = backup_dir / f"shortcuts_{stamp}{suffix}.vdf"
            shutil.copy2(src, dst)
            created.append(str(dst))
        self._rotate_backups(backup_dir)
        return {"success": True, "files": created}

    def _list_backups_sync(self):
        backup_dir = self._backups_dir()
        if not backup_dir.exists():
            return []
        files = sorted(
            [p for p in backup_dir.glob("shortcuts_*.vdf") if p.is_file()],
            key=lambda p: (p.stat().st_mtime, p.name),
            reverse=True,
        )
        result = []
        for p in files:
            try:
                stat = p.stat()
                items = self._read_shortcuts(p, include_artwork=False)
                non_util = [x for x in items if not x.get("utilityShortcut")]
                result.append({
                    "filename": p.name,
                    "createdAt": int(stat.st_mtime * 1000),
                    "sizeBytes": stat.st_size,
                    "shortcutCount": len(non_util),
                })
            except Exception:
                continue
        return result

    async def list_backups(self):
        return await asyncio.to_thread(self._list_backups_sync)

    def _inspect_backup_sync(self, filename: str):
        safe_name = os.path.basename(str(filename or "").strip())
        if not safe_name or not safe_name.endswith(".vdf"):
            return {"missing": [], "error": "Invalid backup filename."}
        backup_path = self._backups_dir() / safe_name
        if not backup_path.exists() or not backup_path.is_file():
            return {"missing": [], "error": "Backup file not found."}

        try:
            backup_items = self._read_shortcuts(backup_path, include_artwork=False)
        except Exception as exc:
            return {"missing": [], "error": str(exc)}

        live_items = self._read_all_shortcuts(include_artwork=False)
        live_app_ids = {int(i["appId"]) & 0xFFFFFFFF for i in live_items if i.get("appId") is not None}
        live_exes = {self._canonical_path(i.get("exe", "")) for i in live_items if i.get("exe")}

        missing = []
        for item in backup_items:
            if item.get("utilityShortcut"):
                continue
            app_id = item.get("appId")
            canon_exe = self._canonical_path(item.get("exe", ""))
            if app_id is not None and (int(app_id) & 0xFFFFFFFF) in live_app_ids:
                continue
            if canon_exe and canon_exe in live_exes:
                continue
            missing.append({
                "appId": app_id,
                "name": item.get("name", "Unnamed shortcut"),
                "exe": item.get("exe", ""),
                "startDir": item.get("startDir", ""),
                "launchOptions": item.get("launchOptions", ""),
                "existsOnDisk": bool(canon_exe and os.path.exists(canon_exe)),
            })
        missing.sort(key=lambda x: x["name"].lower())
        return {"missing": missing, "error": None}

    async def inspect_backup(self, filename: str):
        return await asyncio.to_thread(self._inspect_backup_sync, filename)

    # --- Suggested watched folders ---

    def _get_suggested_folders_sync(self):
        settings = self._load_settings()
        existing = {self._scan_path(p) for p in settings.get("watchedFolders", []) if p}
        existing_canon = {self._canonical_path(p) for p in settings.get("watchedFolders", []) if p}
        user_home = Path(self._user_home())

        candidates = [
            user_home / "Games",
            user_home / "Downloads",
            user_home / "Desktop",
        ]
        for media_root in (Path("/run/media/deck"), Path("/run/media")):
            if media_root.exists() and media_root.is_dir():
                try:
                    for child in sorted(media_root.iterdir(), key=lambda p: p.name.lower()):
                        if child.is_dir() and not child.name.startswith("."):
                            candidates.append(child)
                except (OSError, PermissionError):
                    pass

        suggestions = []
        seen = set()
        for cand in candidates:
            try:
                if not cand.exists() or not cand.is_dir():
                    continue
                scanned = self._scan_path(str(cand))
                canon = self._canonical_path(str(cand))
                if not scanned or scanned in seen or scanned in existing or canon in existing_canon:
                    continue
                seen.add(scanned)
                suggestions.append({
                    "name": cand.name or scanned,
                    "path": scanned,
                    "isRemovable": scanned.startswith("/run/media/"),
                })
            except OSError:
                continue
        return suggestions

    async def get_suggested_folders(self):
        return await asyncio.to_thread(self._get_suggested_folders_sync)

    async def _main(self):
        self._init_runtime_state()
        decky.logger.info("Library Doctor loaded")

    async def _unload(self):
        with self._scan_state_lock:
            event = self._active_scan_event
        if event is not None:
            event.set()
        decky.logger.info("Library Doctor unloaded")