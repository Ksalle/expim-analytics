"""Build the GitHub Pages demo into _site/: `python3 build_pages.py`.

The demo has no server. The browser runs the Python modules from app/ through Pyodide
(CPython compiled to WebAssembly), and pages/ connects them to the unchanged UI.
"""
import hashlib
import json
import re
import shutil
import tarfile
import urllib.request
import zipfile
from pathlib import Path
from typing import Dict, List

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "_site"
CACHE = ROOT / "data" / "pyodide-cache"

# To upgrade, change both lines; the hash is shown next to the file on the GitHub release page.
PYODIDE_VERSION = "314.0.8"
CORE_SHA256 = "ff3e5f9d9bc8e98ff30b99515535fc24d375994f47a978c61975d653e162ca37"

CORE_URL = ("https://github.com/pyodide/pyodide/releases/download/"
            f"{PYODIDE_VERSION}/pyodide-core-{PYODIDE_VERSION}.tar.bz2")
PACKAGES_URL = f"https://cdn.jsdelivr.net/pyodide/v{PYODIDE_VERSION}/full/"
CORE_FILES = ("pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip")

NOTICE = ("Демо работает в вашем браузере. Добавленные операции видны только вам "
          "и пропадут после перезагрузки страницы.")


def download(url: str, sha256: str) -> Path:
    """Return the cached file, downloading it if needed. The hash is checked every time."""
    path = CACHE / url.rsplit("/", 1)[-1]
    if not path.exists():
        print(f"Downloading {url}")
        CACHE.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(url, timeout=60) as response:
            path.write_bytes(response.read())
    actual = hashlib.sha256(path.read_bytes()).hexdigest()
    if actual != sha256:
        path.unlink()
        raise SystemExit(f"SHA-256 mismatch for {url}\n  expected {sha256}\n  received {actual}")
    return path


def add_pyodide(target: Path) -> None:
    target.mkdir()
    with tarfile.open(download(CORE_URL, CORE_SHA256)) as core:
        for name in CORE_FILES:
            (target / name).write_bytes(core.extractfile(f"pyodide/{name}").read())
        lock = json.load(core.extractfile("pyodide/pyodide-lock.json"))

    # The lock file describes hundreds of packages, the app needs only pydantic.
    lock["packages"] = with_dependencies(lock["packages"], "pydantic")
    for package in lock["packages"].values():
        shutil.copy(download(PACKAGES_URL + package["file_name"], package["sha256"]), target)
    (target / "pyodide-lock.json").write_text(json.dumps(lock), encoding="utf-8")
    (target / "NOTICE.txt").write_text(
        f"Pyodide {PYODIDE_VERSION}, unmodified binaries, license MPL-2.0.\n"
        "Source code: https://github.com/pyodide/pyodide\n", encoding="utf-8")


def with_dependencies(packages: Dict[str, dict], *names: str) -> Dict[str, dict]:
    selected: Dict[str, dict] = {}
    queue: List[str] = list(names)
    while queue:
        # Dependencies may be spelled "pydantic_core" while the key is "pydantic-core".
        name = re.sub(r"[-_.]+", "-", queue.pop()).lower()
        if name not in selected:
            selected[name] = packages[name]
            queue += packages[name]["depends"]
    return selected


def add_python_sources(target: Path) -> None:
    app = ROOT / "app"
    sources = [path for pattern in ("*.py", "*.sql", "*.json") for path in sorted(app.glob(pattern))
               if path.name != "main.py"]  # the HTTP layer, replaced by the adapter
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sources:
            archive.write(path, f"app/{path.name}")
        archive.write(ROOT / "pages" / "adapter.py", "adapter.py")


def adapt_index(index: Path) -> None:
    html = index.read_text(encoding="utf-8")
    for marker, addition in (
        ('<script src="app.js"', '<link rel="stylesheet" href="demo.css">\n'
                                 '  <script src="transport.js" defer></script>\n  '),
        ('<header class="topbar">', f'<p class="demo-note">{NOTICE}</p>\n  '),
    ):
        if html.count(marker) != 1:
            raise SystemExit(f"app/static/index.html must contain {marker} exactly once")
        html = html.replace(marker, addition + marker)
    index.write_text(html, encoding="utf-8")


def main() -> None:
    shutil.rmtree(SITE, ignore_errors=True)
    shutil.copytree(ROOT / "app" / "static", SITE)
    for name in ("transport.js", "worker.js", "demo.css"):
        shutil.copy(ROOT / "pages" / name, SITE)
    adapt_index(SITE / "index.html")
    add_python_sources(SITE / "app.zip")
    add_pyodide(SITE / "pyodide")
    (SITE / ".nojekyll").touch()  # publish the files as they are

    size = sum(path.stat().st_size for path in SITE.rglob("*") if path.is_file())
    print(f"Built {SITE} ({size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
