# -*- mode: python ; coding: utf-8 -*-
"""Recette PyInstaller de Cat Music (Windows) - executable autonome (--onefile).

Produit un seul fichier `CatMusic.exe` qui contient tout : Python, pywebview,
yt-dlp, l'interface web et FFmpeg. Aucun dossier `_internal` a cote.

FFmpeg y est range sous forme d'archive (`ffmpeg.zip`, preparee par build.py) :
l'application la decompresse une seule fois dans %LOCALAPPDATA%\\CatMusic, au
lieu de laisser PyInstaller extraire ~200 Mo de binaires a chaque lancement.

Ne pas lancer directement : utiliser `python packaging/windows/build.py`.
"""
import os
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

ROOT = Path(SPECPATH).resolve().parent.parent
HERE = Path(SPECPATH).resolve()

hiddenimports = (
    collect_submodules("webview.platforms")   # moteur WebView2 (winforms + pythonnet)
    + collect_submodules("yt_dlp.extractor")  # extracteurs charges dynamiquement
    + ["clr", "mutagen", "requests"]
)

datas = [(str(ROOT / "web"), "web")]
# FFmpeg integre (facultatif : build.py --no-ffmpeg le laisse de cote)
ffmpeg_zip = os.environ.get("CATMUSIC_FFMPEG_ZIP")
if ffmpeg_zip and Path(ffmpeg_zip).exists():
    datas += [(ffmpeg_zip, "."), (str(Path(ffmpeg_zip).with_suffix(".id")), ".")]

a = Analysis(
    [str(ROOT / "main.py")],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    runtime_hooks=[],
    excludes=[
        "tkinter", "unittest", "pydoc_data", "test",
        "PyQt5", "PyQt6", "PySide2", "PySide6", "gi", "cefpython3",
        "numpy", "matplotlib", "IPython", "pygame",
    ],
    noarchive=False,
    optimize=0,
)
# L'apercu de developpement n'a rien a faire dans la version distribuee
a.datas = [d for d in a.datas if not d[0].replace("\\", "/").endswith("web/mock.html")]

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,             # tout est integre dans l'exe : mode « onefile »
    a.datas,
    [],
    name="CatMusic",
    icon=str(HERE / "catmusic.ico"),
    version=str(HERE / "version_info.txt"),
    console=False,          # application fenetree : pas de console noire
    disable_windowed_traceback=False,
    upx=False,
    runtime_tmpdir=None,    # extraction dans %TEMP%, nettoyee a la fermeture
)
