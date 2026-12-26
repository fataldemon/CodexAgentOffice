"""Build audited, allowlisted distributions. Run from the repository root."""

import argparse
import hashlib
from importlib import metadata
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

from codex_agent_office import __version__
from codex_agent_office.office import PUBLIC

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "codex_agent_office"
NAME = f"AgentOffice-{__version__}"
MODULES = (
    "__init__",
    "__main__",
    "analyst",
    "briefing",
    "demo",
    "evidence",
    "launch",
    "meter",
    "office",
    "log_index",
    "project",
    "roles",
    "seating",
    "streams",
    "workflows",
    "workspaces",
)
TESTS = (
    "test_analysis",
    "test_bundle",
    "test_intake",
    "test_office",
    "test_projects",
    "test_usage",
    "test_workflows",
    "test_standalone",
)
REPO = (
    ".gitignore",
    ".gitattributes",
    "README.md",
    "Start.cmd",
    "pyproject.toml",
    "docs/guide.md",
    "docs/development.md",
    "docs/quickstart.txt",
    "scripts/__init__.py",
    "scripts/icon.ps1",
    "scripts/AgentOffice.ico",
    "scripts/windows_entry.py",
    "scripts/release.py",
    "tests/test_graph.js",
)


def source_files():
    yield from REPO
    for module in MODULES:
        yield f"{PACKAGE}/{module}.py"
    for name in sorted(PUBLIC):
        yield f"{PACKAGE}/static/{name}"
    for name in TESTS:
        yield f"tests/{name}.py"


def package(destination):
    with ZipFile(destination, "x", compression=ZIP_DEFLATED) as archive:
        for name in source_files():
            data = (ROOT / name).read_bytes()
            if name.endswith((".cmd", ".ps1")):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            archive.writestr(name, data)


def version_resource():
    version = tuple(int(n) for n in __version__.split(".")) + (0,)
    fields = {
        "FileDescription": "Agent Office",
        "ProductName": "Agent Office",
        "FileVersion": __version__,
        "ProductVersion": __version__,
        "OriginalFilename": "AgentOffice.exe",
        "InternalName": "AgentOffice",
    }
    strings = ", ".join(f"StringStruct({k!r}, {v!r})" for k, v in fields.items())
    return f"""VSVersionInfo(ffi=FixedFileInfo(filevers={version}, prodvers={version},
               mask=63, flags=0, OS=262148, fileType=1, subtype=0, date=(0,0)),
               kids=[StringFileInfo([StringTable('040904B0', [{strings}])]),
               VarFileInfo([VarStruct('Translation', [1033,1200])])])"""


def build_exe(work):
    if sys.platform != "win32" or struct.calcsize("P") != 8:
        raise RuntimeError("The Windows build needs a 64-bit Windows Python.")
    work.mkdir(parents=True, exist_ok=True)
    icon = ROOT / "scripts/AgentOffice.ico"
    version = work / "version.txt"
    version.write_text(version_resource(), encoding="utf8")
    # Build from a clean staging tree. A stray config file beside source can
    # never become a module or a bundled asset.
    staged = work / "src"
    for name in source_files():
        if name.startswith(PACKAGE + "/") or name == "scripts/windows_entry.py":
            path = staged / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes((ROOT / name).read_bytes())
    args = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--name",
        "AgentOffice",
        "--onefile",
        "--windowed",
        "--noupx",
        "--log-level",
        "WARN",
        "--icon",
        str(icon),
        "--version-file",
        str(version),
        "--workpath",
        str(work / "work"),
        "--distpath",
        str(work / "out"),
        "--specpath",
        str(work),
        "--paths",
        str(staged),
        "--add-data",
        f"{staged / PACKAGE / 'static'}{os.pathsep}{PACKAGE}/static",
        "--exclude-module",
        "PIL",
        "--exclude-module",
        "tkinter",
        "--exclude-module",
        "numpy",
        "--exclude-module",
        "setuptools",
        str(staged / "scripts/windows_entry.py"),
    ]
    subprocess.run(args, cwd=staged, check=True)
    return work / "out" / "AgentOffice.exe"


def windows_zip(dest, exe):
    with ZipFile(dest, "x", compression=ZIP_DEFLATED) as archive:
        archive.write(exe, "AgentOffice.exe")
        archive.writestr("使用说明.txt", b"\xef\xbb\xbf" + (ROOT / "docs/quickstart.txt").read_bytes())
        archive.write(ROOT / "docs/guide.md", "完整指南.md")
        archive.write(Path(sys.base_prefix) / "LICENSE.txt", "Notices/Python.txt")
        archive.writestr(
            "Notices/PyInstaller.txt", metadata.distribution("pyinstaller").read_text("COPYING.txt")
        )


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--windows", action="store_true", help="also build a Windows x64 executable")
    cli.add_argument("--out", type=Path, default=ROOT / "dist")
    args = cli.parse_args()
    folder = args.out.resolve()
    folder.mkdir(parents=True, exist_ok=True)
    src = folder / (NAME + "-source.zip")
    outputs = [src]
    if args.windows:
        outputs.append(folder / (NAME + "-windows-x64.zip"))
    sums = folder / (NAME + "-SHA256SUMS.txt")
    if any(p.exists() for p in outputs + [sums]):
        cli.error("Destination in use. Pass --out with a new directory.")
    with tempfile.TemporaryDirectory(prefix="office-build-") as tmp:
        if args.windows:
            exe = build_exe(Path(tmp))
            windows_zip(outputs[1], exe)
        package(src)
    hashes = []
    for result in outputs:
        with ZipFile(result) as archive:
            if archive.testzip() is not None:
                raise ValueError("Archive verification failed")
        hashes.append(hashlib.sha256(result.read_bytes()).hexdigest() + "  " + result.name)
        print(result)
    sums.write_text("\n".join(hashes) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
