#!/usr/bin/env python3
"""Construit Cat Music pour Windows : un exe autonome, puis son installateur.

    python packaging/windows/build.py              # tout : exe + installateur
    python packaging/windows/build.py --no-installer
    python packaging/windows/build.py --ffmpeg-dir C:/ffmpeg/bin

Etapes :
  1. FFmpeg       -> archive build/windows/ffmpeg.zip (telecharge si besoin)
  2. PyInstaller  -> build/windows/dist/CatMusic.exe (--onefile : un seul fichier,
                     FFmpeg compris, aucun dossier _internal)
  3. WebView2     -> programme d'installation Microsoft (si absent du PC cible)
  4. Inno Setup   -> build/windows/CatMusic-Setup.exe

Prerequis : pip install -r requirements.txt pyinstaller ; Inno Setup 6.3+ ou 7
(https://jrsoftware.org/isdl.php, ou `winget install JRSoftware.InnoSetup`).
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
BUILD = ROOT / "build" / "windows"
DIST = BUILD / "dist"
APP_EXE = DIST / "CatMusic.exe"
FFMPEG_ZIP = BUILD / "ffmpeg.zip"
CACHE = BUILD / "cache"
REDIST = BUILD / "redist"

FFMPEG_URL = ("https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/"
              "ffmpeg-n9.1-latest-win64-gpl-shared-9.1.zip")
WEBVIEW2_URL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"


def say(message: str) -> None:
    print(f"\n==> {message}", flush=True)


def app_version() -> str:
    text = (ROOT / "catmusic" / "__init__.py").read_text(encoding="utf-8")
    match = re.search(r'__version__\s*=\s*"([^"]+)"', text)
    if not match:
        sys.exit("Version introuvable dans catmusic/__init__.py")
    return match.group(1)


def write_version_info(version: str) -> None:
    """Met a jour la ressource de version de l'exe (Proprietes > Details)."""
    parts = [int(p) for p in re.findall(r"\d+", version)[:4]]
    parts += [0] * (4 - len(parts))
    numbers = ", ".join(str(p) for p in parts)
    path = HERE / "version_info.txt"
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"filevers=\([^)]*\)", f"filevers=({numbers})", text)
    text = re.sub(r"prodvers=\([^)]*\)", f"prodvers=({numbers})", text)
    text = re.sub(r"StringStruct\('FileVersion', '[^']*'\)",
                  f"StringStruct('FileVersion', '{version}')", text)
    text = re.sub(r"StringStruct\('ProductVersion', '[^']*'\)",
                  f"StringStruct('ProductVersion', '{version}')", text)
    path.write_text(text, encoding="utf-8")


def download(url: str, target: Path) -> Path:
    if target.exists() and target.stat().st_size > 0:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    print(f"    téléchargement : {url}")
    partial = target.with_suffix(target.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": "CatMusic-build"})
    with urllib.request.urlopen(request, timeout=120) as response, open(partial, "wb") as out:
        shutil.copyfileobj(response, out, length=1 << 20)
    partial.replace(target)
    return target


# ------------------------------------------------------------------ etapes
def run_pyinstaller(with_ffmpeg: bool) -> None:
    say("PyInstaller : création de CatMusic.exe (fichier unique)")
    shutil.rmtree(DIST, ignore_errors=True)
    env = dict(os.environ)
    if with_ffmpeg:
        env["CATMUSIC_FFMPEG_ZIP"] = str(FFMPEG_ZIP)
    else:
        env.pop("CATMUSIC_FFMPEG_ZIP", None)
    subprocess.run([
        sys.executable, "-m", "PyInstaller", str(HERE / "catmusic.spec"),
        "--noconfirm", "--clean",
        "--distpath", str(DIST), "--workpath", str(BUILD / "work"),
    ], check=True, cwd=ROOT, env=env)
    if not APP_EXE.exists():
        sys.exit("PyInstaller n'a pas produit CatMusic.exe")
    print(f"    {APP_EXE} ({APP_EXE.stat().st_size / 1_048_576:.0f} Mo)")


def find_ffmpeg_bin(explicit: str | None) -> Path:
    if explicit:
        folder = Path(explicit)
        if folder.is_file():
            folder = folder.parent
        if not (folder / "ffmpeg.exe").exists():
            sys.exit(f"ffmpeg.exe introuvable dans {folder}")
        return folder
    archive = download(FFMPEG_URL, CACHE / "ffmpeg.zip")
    unpacked = CACHE / "ffmpeg"
    if not any(unpacked.glob("*/bin/ffmpeg.exe")):
        shutil.rmtree(unpacked, ignore_errors=True)
        with zipfile.ZipFile(archive) as zf:
            zf.extractall(unpacked)
    return next(unpacked.glob("*/bin/ffmpeg.exe")).parent


def pack_ffmpeg(explicit: str | None) -> None:
    """Range ffmpeg/ffprobe (+ DLL) dans une archive integree a l'exe."""
    say("FFmpeg : préparation de l'archive intégrée")
    source = find_ffmpeg_bin(explicit)
    check = subprocess.run([str(source / "ffmpeg.exe"), "-version"],
                           capture_output=True, text=True, check=False)
    if check.returncode != 0:
        sys.exit(f"ffmpeg.exe de {source} ne démarre pas (DLL manquante ?)")
    files = [item for item in sorted(source.iterdir())
             # ffplay n'est pas utilise par Cat Music
             if item.suffix.lower() == ".dll" or item.name.lower() in ("ffmpeg.exe", "ffprobe.exe")]
    if not any(f.name.lower() == "ffprobe.exe" for f in files):
        print("    attention : ffprobe.exe absent (conversion des téléchargements limitée)")
    licences = list(source.parent.glob("LICENSE*"))

    FFMPEG_ZIP.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha1()
    with zipfile.ZipFile(FFMPEG_ZIP, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for item in files:
            zf.write(item, item.name)
            digest.update(item.name.encode())
            digest.update(str(item.stat().st_size).encode())
        for licence in licences[:1]:
            zf.write(licence, "LICENSE.txt")
    # Empreinte : une nouvelle version de FFmpeg sera redecompressee chez l'utilisateur
    FFMPEG_ZIP.with_suffix(".id").write_text(digest.hexdigest()[:12], encoding="utf-8")
    size = FFMPEG_ZIP.stat().st_size / 1_048_576
    print(f"    {len(files)} fichiers, archive de {size:.0f} Mo - {check.stdout.splitlines()[0]}")


def fetch_webview2() -> None:
    say("WebView2 : programme d'installation Microsoft")
    download(WEBVIEW2_URL, REDIST / "MicrosoftEdgeWebview2Setup.exe")


def find_iscc(explicit: str | None) -> Path | None:
    candidates = [explicit, os.environ.get("ISCC")]
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"),
                 os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs")):
        if base:
            for name in ("Inno Setup 7", "Inno Setup 6"):
                candidates.append(os.path.join(base, name, "ISCC.exe"))
    candidates.append(shutil.which("ISCC") or shutil.which("iscc"))
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return Path(candidate)
    return None


def build_installer(version: str, iscc: Path) -> Path:
    say(f"Inno Setup : création de l'installateur ({iscc})")
    subprocess.run([
        str(iscc), "/Qp",
        f"/DAppVersion={version}",
        f"/DSourceExe={APP_EXE}",
        f"/DRedistDir={REDIST}",
        f"/DOutputDir={BUILD}",
        str(HERE / "catmusic.iss"),
    ], check=True, cwd=HERE)
    return BUILD / "CatMusic-Setup.exe"


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):
            pass
    if sys.platform != "win32":
        sys.exit("Ce script construit la version Windows : lancez-le sous Windows.")
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--ffmpeg-dir", help="dossier contenant ffmpeg.exe / ffprobe.exe à intégrer")
    parser.add_argument("--no-ffmpeg", action="store_true", help="ne pas intégrer FFmpeg")
    parser.add_argument("--iscc", help="chemin de ISCC.exe (Inno Setup)")
    parser.add_argument("--no-installer", action="store_true",
                        help="s'arrêter après CatMusic.exe (exe autonome, sans installateur)")
    args = parser.parse_args()

    version = app_version()
    print(f"Cat Music {version} - construction Windows")
    write_version_info(version)
    if not args.no_ffmpeg:
        pack_ffmpeg(args.ffmpeg_dir)
    run_pyinstaller(with_ffmpeg=not args.no_ffmpeg)

    if args.no_installer:
        say(f"Terminé : {APP_EXE}")
        return 0

    iscc = find_iscc(args.iscc)
    if not iscc:
        print("\nInno Setup est introuvable : l'exe autonome est prêt\n"
              f"  {APP_EXE}\nmais l'installateur n'a pas été créé.\n"
              "Installez Inno Setup (winget install JRSoftware.InnoSetup) puis relancez.")
        return 2
    fetch_webview2()
    setup = build_installer(version, iscc)
    size = setup.stat().st_size / 1_048_576
    say(f"Terminé : {setup} ({size:.0f} Mo)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
