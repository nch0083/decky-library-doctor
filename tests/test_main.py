import asyncio
import importlib
import logging
import os
import struct
import sys
import tempfile
import types
import unittest
from pathlib import Path


def _pack_vdf_string(key: str, value: str) -> bytes:
    return b"\x01" + key.encode("utf-8") + b"\x00" + value.encode("utf-8") + b"\x00"


def _pack_vdf_uint32(key: str, value: int) -> bytes:
    return b"\x02" + key.encode("utf-8") + b"\x00" + struct.pack("<I", value & 0xFFFFFFFF)


def _build_shortcuts_vdf(entries: list[dict]) -> bytes:
    body = bytearray()
    body += b"\x00shortcuts\x00"
    for idx, entry in enumerate(entries):
        body += b"\x00" + str(idx).encode("utf-8") + b"\x00"
        if "appid" in entry and entry["appid"] is not None:
            body += _pack_vdf_uint32("appid", entry["appid"])
        body += _pack_vdf_string("AppName", entry.get("name", "Unnamed"))
        body += _pack_vdf_string("Exe", entry.get("exe", ""))
        body += _pack_vdf_string("StartDir", entry.get("start_dir", ""))
        body += _pack_vdf_string("LaunchOptions", entry.get("launch_options", ""))
        body += b"\x08"
    body += b"\x08\x08"
    return bytes(body)


class LibraryDoctorBackendTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.user_home = self.root / "home" / "tester"
        self.settings_dir = self.root / "settings"
        self.userdata_config = self.user_home / ".local" / "share" / "Steam" / "userdata" / "12345" / "config"
        self.grid_dir = self.userdata_config / "grid"
        self.games_dir = self.user_home / "Games"

        self.userdata_config.mkdir(parents=True)
        self.grid_dir.mkdir(parents=True)
        self.games_dir.mkdir(parents=True)
        self.settings_dir.mkdir(parents=True)

        fake_decky = types.ModuleType("decky")
        fake_decky.DECKY_PLUGIN_SETTINGS_DIR = str(self.settings_dir)
        fake_decky.DECKY_USER_HOME = str(self.user_home)
        fake_decky.logger = logging.getLogger("library_doctor_test")
        fake_decky.logger.addHandler(logging.NullHandler())
        sys.modules["decky"] = fake_decky

        repo_root = str(Path(__file__).resolve().parents[1])
        if repo_root not in sys.path:
            sys.path.insert(0, repo_root)
        if "main" in sys.modules:
            self.main_mod = importlib.reload(sys.modules["main"])
        else:
            self.main_mod = importlib.import_module("main")

        self.plugin = self.main_mod.Plugin()
        asyncio.run(self.plugin._main())

    def tearDown(self):
        self._tmp.cleanup()

    def _write_vdf(self, entries: list[dict]) -> Path:
        vdf_path = self.userdata_config / "shortcuts.vdf"
        vdf_path.write_bytes(_build_shortcuts_vdf(entries))
        return vdf_path

    def _create_game(self, rel_dir: str, exe_name: str, payload_bytes: int = 1024) -> tuple[Path, Path]:
        game_dir = self.games_dir / rel_dir
        game_dir.mkdir(parents=True, exist_ok=True)
        exe_path = game_dir / exe_name
        exe_path.write_bytes(b"X" * payload_bytes)
        return game_dir, exe_path

    def test_vdf_parsing_artwork_index_and_utility_filtering(self):
        game_dir, exe_path = self._create_game("AlphaGame", "Alpha.exe", 512)
        (self.grid_dir / "1001p.png").write_bytes(b"png")
        (self.grid_dir / "1001_hero.jpg").write_bytes(b"jpg")

        self._write_vdf([
            {"appid": 1001, "name": "Alpha", "exe": f'"{exe_path}"', "start_dir": str(game_dir)},
            {"appid": 1002, "name": "Google Chrome", "exe": "/usr/bin/flatpak", "launch_options": "run com.google.Chrome"},
        ])

        without_art = self.plugin._read_all_shortcuts(include_artwork=False)
        self.assertEqual(len(without_art), 2)
        alpha_no_art = next(i for i in without_art if i["appId"] == 1001)
        self.assertNotIn("artwork", alpha_no_art)
        self.assertEqual(alpha_no_art["status"], "healthy")

        chrome = next(i for i in without_art if i["appId"] == 1002)
        self.assertTrue(chrome["utilityShortcut"])

        with_art = self.plugin._read_all_shortcuts(include_artwork=True)
        alpha_art = next(i for i in with_art if i["appId"] == 1001)["artwork"]
        self.assertTrue(alpha_art["capsule"])
        self.assertTrue(alpha_art["hero"])
        self.assertFalse(alpha_art["wide"])
        self.assertEqual(alpha_art["count"], 2)

    def test_validate_delete_target_protects_roots_and_watched_folders(self):
        asyncio.run(self.plugin.save_settings([str(self.games_dir)], [], ""))
        game_dir, exe_path = self._create_game("SafeGame", "Game.exe", 2048)

        ok, _, _ = self.plugin._validate_delete_target(str(game_dir), str(exe_path))
        self.assertTrue(ok)

        for unsafe in ("/", "/home", "/home/deck", str(self.user_home), str(self.games_dir), "/run/media/deck/card"):
            ok, reason, _ = self.plugin._validate_delete_target(unsafe)
            self.assertFalse(ok, f"Expected {unsafe} to be blocked")
            self.assertTrue(bool(reason))

        other_dir, _ = self._create_game("OtherGame", "Other.exe", 128)
        ok, reason, _ = self.plugin._validate_delete_target(str(other_dir), str(exe_path))
        self.assertFalse(ok)
        self.assertIn("outside", reason.lower())

    def test_prepare_collection_cleanup_without_scan_and_dedup_size(self):
        asyncio.run(self.plugin.save_settings([str(self.games_dir)], [], ""))
        game_a, exe_a1 = self._create_game("GameA", "Main.exe", 4000)
        exe_a2 = game_a / "Launcher.exe"
        exe_a2.write_bytes(b"Y" * 1000)
        game_b, exe_b = self._create_game("GameB/Binaries/Win64", "GameB-Win64-Shipping.exe", 2500)
        missing_exe = self.games_dir / "GoneGame" / "Gone.exe"

        self._write_vdf([
            {"appid": 2001, "name": "Game A", "exe": str(exe_a1), "start_dir": str(game_a)},
            {"appid": 2002, "name": "Game A Launcher", "exe": str(exe_a2), "start_dir": str(game_a)},
            {"appid": 2003, "name": "Game B", "exe": str(exe_b), "start_dir": str(game_b)},
            {"appid": 2004, "name": "Gone Game", "exe": str(missing_exe), "start_dir": str(missing_exe.parent)},
            {"appid": 2005, "name": "Firefox", "exe": "/usr/bin/firefox", "start_dir": "/usr/bin"},
        ])

        # Request collection containing Game A (only 2001), Game B (2003), Gone Game (2004), utility (2005), and an official Steam AppID (999999)
        res = asyncio.run(self.plugin.prepare_collection_cleanup([2001, 2003, 2004, 2005, 999999]))
        entries = {e["appId"]: e for e in res["entries"]}

        self.assertEqual(set(entries.keys()), {2001, 2003, 2004})
        self.assertEqual(entries[2001]["sizeBytes"], 5000)
        self.assertTrue(entries[2001]["canDelete"])
        self.assertTrue(entries[2001]["exists"])
        # AppID 2002 shares GameA folder, so it must be reported in overlappingAppIds
        self.assertEqual(entries[2001]["overlappingAppIds"], [2002])

        self.assertEqual(entries[2003]["deletePath"], os.path.realpath(str(self.games_dir / "GameB")))
        self.assertEqual(entries[2003]["sizeBytes"], 2500)

        # Missing folder can still be cleaned up (shortcut removal), with exists=False and sizeBytes=0
        self.assertTrue(entries[2004]["canDelete"])
        self.assertFalse(entries[2004]["exists"])
        self.assertEqual(entries[2004]["sizeBytes"], 0)
        self.assertEqual(res["totalBytes"], 7500)

        # If both 2001 and 2002 are in the collection, totalBytes must not double-count GameA!
        res_both = asyncio.run(self.plugin.prepare_collection_cleanup([2001, 2002]))
        self.assertEqual(res_both["totalBytes"], 5000)

    def test_adjust_delete_path_wider_and_narrower_updates_size_and_safety(self):
        asyncio.run(self.plugin.save_settings([str(self.games_dir)], [], ""))
        sub_dir, exe_path = self._create_game("DeepGame/Binaries/Win64", "Deep.exe", 3000)
        extra_file = self.games_dir / "DeepGame" / "Data.pak"
        extra_file.write_bytes(b"Z" * 7000)

        self._write_vdf([
            {"appid": 3001, "name": "Deep Game", "exe": str(exe_path), "start_dir": str(sub_dir)},
        ])

        game_root = os.path.realpath(str(self.games_dir / "DeepGame"))
        # Narrower from DeepGame -> DeepGame/Binaries
        narrower = asyncio.run(self.plugin.adjust_delete_path(game_root, str(exe_path), "narrower", 3001))
        self.assertTrue(narrower["canDelete"])
        self.assertEqual(narrower["deletePath"], os.path.realpath(str(self.games_dir / "DeepGame" / "Binaries")))
        self.assertEqual(narrower["sizeBytes"], 3000)

        # Wider from DeepGame -> Games (watched folder, must be blocked!)
        wider = asyncio.run(self.plugin.adjust_delete_path(game_root, str(exe_path), "wider", 3001))
        self.assertFalse(wider["canDelete"])

        # Narrower from Win64 must NOT select the exe file itself
        win64_real = os.path.realpath(str(sub_dir))
        at_leaf = asyncio.run(self.plugin.adjust_delete_path(win64_real, str(exe_path), "narrower", 3001))
        self.assertEqual(at_leaf["deletePath"], win64_real)

    def test_delete_directory_invalidates_only_deleted_cache_entry(self):
        asyncio.run(self.plugin.save_settings([str(self.games_dir)], [], ""))
        game_a, exe_a = self._create_game("KeepGame", "Keep.exe", 1111)
        game_b, exe_b = self._create_game("DropGame", "Drop.exe", 2222)

        self._write_vdf([
            {"appid": 4001, "name": "Keep", "exe": str(exe_a), "start_dir": str(game_a)},
            {"appid": 4002, "name": "Drop", "exe": str(exe_b), "start_dir": str(game_b)},
        ])

        storage_before = asyncio.run(self.plugin.get_library_storage(False))
        self.assertEqual(storage_before["totalBytes"], 3333)

        deleted = asyncio.run(self.plugin.delete_game_directory(str(game_b), str(exe_b)))
        self.assertTrue(deleted["success"])
        self.assertFalse(game_b.exists())

        cache = self.plugin._load_size_cache()["entries"]
        self.assertIn(os.path.realpath(str(game_a)), cache)
        self.assertNotIn(os.path.realpath(str(game_b)), cache)

        # Next non-forced storage check reuses cached entry for KeepGame!
        storage_after = asyncio.run(self.plugin.get_library_storage(False))
        keep_item = next(g for g in storage_after["games"] if g["name"] == "Keep")
        self.assertTrue(keep_item["cached"])
        self.assertEqual(keep_item["sizeBytes"], 1111)

    def test_check_shortcuts_present_and_snapshot(self):
        game_a, exe_a = self._create_game("DupGame", "Dup.exe", 500)
        self._write_vdf([
            {"appid": 5001, "name": "Dup 1", "exe": str(exe_a), "start_dir": str(game_a)},
            {"appid": 5002, "name": "Dup 2", "exe": str(exe_a), "start_dir": str(game_a)},
        ])

        presence = asyncio.run(self.plugin.check_shortcuts_present([5001, 5999]))
        self.assertEqual(presence["remaining"], [5001])
        self.assertFalse(presence["allRemoved"])

        snap = asyncio.run(self.plugin.get_shortcuts_snapshot())
        self.assertEqual(snap["total"], 2)
        self.assertEqual(snap["duplicateShortcuts"], 1)
        self.assertEqual(len(snap["duplicateGroups"]), 1)

        # Remove 5002 from shortcuts.vdf
        self._write_vdf([
            {"appid": 5001, "name": "Dup 1", "exe": str(exe_a), "start_dir": str(game_a)},
        ])
        presence_after = asyncio.run(self.plugin.check_shortcuts_present([5002]))
        self.assertTrue(presence_after["allRemoved"])
        self.assertEqual(presence_after["remaining"], [])

    def test_symlink_watched_folder_ignored_executables_match(self):
        real_games = self.root / "real_storage" / "Games"
        game_folder = real_games / "SymlinkGame"
        game_folder.mkdir(parents=True)
        (game_folder / "HelperTool.exe").write_bytes(b"H")
        (game_folder / "Play.exe").write_bytes(b"P")

        link_games = self.user_home / "GamesLink"
        link_games.symlink_to(real_games)

        lexical_ignored = str(link_games / "SymlinkGame" / "HelperTool.exe")
        asyncio.run(self.plugin.save_settings([str(link_games)], [lexical_ignored], ""))
        self._write_vdf([])

        scan_res = self.plugin._scan_shortcuts_sync()
        unreg_names = [x["name"] for x in scan_res["unregisteredExecutables"]]
        ignored_names = [x["name"] for x in scan_res["ignoredExecutables"]]
        self.assertEqual(unreg_names, ["Play.exe"])
        self.assertEqual(ignored_names, ["HelperTool.exe"])

    def test_get_folder_delete_info(self):
        asyncio.run(self.plugin.save_settings([str(self.games_dir)], [], ""))
        orphan_dir, orphan_exe = self._create_game("OrphanGame", "Orphan.exe", 4321)
        self._write_vdf([])

        info = asyncio.run(self.plugin.get_folder_delete_info(str(orphan_dir), str(orphan_exe)))
        self.assertTrue(info["canDelete"])
        self.assertTrue(info["exists"])
        self.assertEqual(info["sizeBytes"], 4321)
        self.assertEqual(info["overlappingAppIds"], [])


if __name__ == "__main__":
    unittest.main()
