#!/usr/bin/env python3
"""Export built Grimoire devices to ./dist, a ZIP, the Ableton User Library, and splasteen.com.

  scripts/export.py                 dist + ZIP + library, every device in DEVICES
  scripts/export.py krisis syzygy   dist gets everything; library gets only these (folder names)
  scripts/export.py -n              dry run

./dist is flat (dist/<Name>.amxd) and always mirrors every built device; stale .amxd removed.
Library: $ABLETON_USER_LIBRARY/<Category>/$GRIMOIRE_SUBDIR/<Name>.amxd, category from the
.amxd header devicecode (bytes 8-11): aaaa -> Effects, iiii -> Instruments, mmmm -> MIDI Effects.
ZIP: dist/Grimoire.zip contains every listed device and manuals/<folder>.pdf under
<Category>/$GRIMOIRE_SUBDIR/, ready to extract into the User Library. Folder filters
only affect the library copy. Missing builds/manuals prevent updating the ZIP.
Site: $SPLASTEEN_DOWNLOADS (default ~/Projects/splasteen.com/src/assets/downloads) gets
plugins/<Name>.amxd + plugins/Grimoire.zip and plugin-manuals/<folder>.pdf. Like dist, it ignores
folder filters; nothing is deleted there. Skipped if the downloads folder doesn't exist.
Unchanged files are skipped. Does not build: run each device's build script first.
"""
from __future__ import annotations

import argparse
import filecmp
import io
import os
import shutil
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

# Relative to the repo root. Add new devices here.
DEVICES = [
    "amalgama/device/Amalgama.amxd",
    "atomism/device/Atomism.amxd",
    "calcinatio/device/Calcinatio.amxd",
    "cataclasis/device/Cataclasis.amxd",
    "chiasmus/device/Chiasmus.amxd",
    "krisis/device/Krisis.amxd",
    "materia/device/Materia.amxd",
    "autocatalysis/device/Autocatalysis.amxd",
    "coagula/device/Coagula.amxd",
    "hypna/device/Hypna.amxd",
    "soma/device/Soma.amxd",
    "syzygy/device/Syzygy.amxd",
    "vermiform/device/Vermiform.amxd",
    "vril/device/Vril.amxd",
    "fluxion/device/Fluxion.amxd",
    "girardius/device/Girardius.amxd",
    "pneuma/device/Pneuma.amxd",
    "moirai/device/Moirai.amxd",
]

CATEGORIES = {
    b"aaaa": "Effects",
    b"iiii": "Instruments",
    b"mmmm": "MIDI Effects",
}


def devicecode(path: Path) -> bytes:
    with path.open("rb") as f:
        return f.read(12)[8:12]


def put(src: Path, dest: Path, label: str, dry: bool) -> bool:
    """Copy src -> dest unless byte-identical. Returns True if copied."""
    if dest.is_file() and filecmp.cmp(src, dest, shallow=False):
        print(f"same     {label}")
        return False
    print(f"copy     {label}")
    if not dry:
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dest)
    return True


def bundle(entries: list[tuple[Path, str]], dry: bool) -> None:
    """Create a reproducible ZIP with paths relative to the User Library."""
    dest = DIST / "Grimoire.zip"
    if dry:
        print(f"zip      dist/{dest.name}  ({len(entries)} files)")
        for _, name in entries:
            print(f"  {name}")
        return

    data = io.BytesIO()
    with ZipFile(data, "w", compression=ZIP_DEFLATED) as archive:
        for src, name in entries:
            info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, src.read_bytes())
    content = data.getvalue()
    if dest.is_file() and dest.read_bytes() == content:
        print(f"same     dist/{dest.name}")
        return
    print(f"zip      dist/{dest.name}  ({len(entries)} files)")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(content)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("-n", "--dry-run", action="store_true", help="print what would happen")
    ap.add_argument("folders", nargs="*", help="limit the library copy to these device folders")
    args = ap.parse_args(argv)

    dry: bool = args.dry_run
    wanted_set = {f.lower() for f in args.folders}

    def wanted(folder: str) -> bool:
        return not wanted_set or folder in wanted_set

    lib = Path(
        os.environ.get("ABLETON_USER_LIBRARY")
        or Path.home() / "Music" / "Ableton" / "User Library"
    )
    subdir = os.environ.get("GRIMOIRE_SUBDIR") or "Grimoire"

    have_lib = lib.is_dir()
    if not have_lib:
        print(f"User Library not found: {lib} (set ABLETON_USER_LIBRARY) — dist + ZIP only", file=sys.stderr)

    site = Path(
        os.environ.get("SPLASTEEN_DOWNLOADS")
        or Path.home() / "Projects" / "splasteen.com" / "src" / "assets" / "downloads"
    )
    site_plugins = site / "plugins"
    site_manuals = site / "plugin-manuals"
    have_site = site.is_dir()
    if not have_site:
        print(f"Site downloads not found: {site} (set SPLASTEEN_DOWNLOADS) — skipping site copy", file=sys.stderr)

    copied = same = missing = matched = removed = 0
    keep: set[str] = set()
    entries: list[tuple[Path, str]] = []

    for rel in DEVICES:
        folder = rel.split("/", 1)[0]
        src = ROOT / rel
        name = src.name
        keep.add(name)
        if wanted(folder):
            matched += 1

        if not src.is_file():
            print(f"MISSING  {rel}  (cd {folder} && build first)")
            missing += 1
            continue

        code = devicecode(src)
        cat = CATEGORIES.get(code)
        if cat is None:
            print(f"SKIP     {rel}  (unknown devicecode {code.decode('latin-1')!r})")
            missing += 1
            continue

        archive_dir = Path(cat) / subdir
        entries.append((src, (archive_dir / name).as_posix()))
        manual = ROOT / "manuals" / f"{folder}.pdf"
        if manual.is_file():
            entries.append((manual, (archive_dir / manual.name).as_posix()))
            if have_site:
                if put(manual, site_manuals / manual.name, f"site/plugin-manuals/{manual.name}", dry):
                    copied += 1
                else:
                    same += 1
        else:
            print(f"MISSING  manuals/{folder}.pdf")
            missing += 1

        if put(src, DIST / name, f"dist/{name}", dry):
            copied += 1
        else:
            same += 1

        if have_site:
            if put(src, site_plugins / name, f"site/plugins/{name}", dry):
                copied += 1
            else:
                same += 1

        if have_lib and wanted(folder):
            if put(src, lib / cat / subdir / name, f"{cat}/{subdir}/{name}", dry):
                copied += 1
            else:
                same += 1

    # Drop .amxd files in dist that are no longer in DEVICES.
    if DIST.is_dir():
        for f in sorted(DIST.glob("*.amxd")):
            if f.name in keep:
                continue
            print(f"remove   dist/{f.name}")
            if not dry:
                f.unlink()
            removed += 1

    if wanted_set and matched == 0:
        print(f"no device matched: {' '.join(args.folders)}", file=sys.stderr)
        return 2

    if missing:
        print("SKIP     dist/Grimoire.zip  (missing or invalid devices/manuals; existing ZIP kept)")
    else:
        bundle(entries, dry)
        if have_site:
            zip_src = DIST / "Grimoire.zip"
            if dry:
                print("zip      site/plugins/Grimoire.zip  (follows dist/Grimoire.zip)")
            elif put(zip_src, site_plugins / zip_src.name, f"site/plugins/{zip_src.name}", dry):
                copied += 1
            else:
                same += 1

    if dry:
        print("(dry run)")
    print(f"{copied} copied, {same} unchanged, {removed} removed, {missing} missing")
    return 0 if missing == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
