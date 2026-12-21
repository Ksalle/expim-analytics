"""One-command launcher: `python3 run.py` starts the app, `python3 run.py --test` runs the tests."""
import argparse
import os
import socket
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV = ROOT / ".venv"
PYTHON = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
HOST = "127.0.0.1"


def install(requirements: str) -> None:
    """Prepare the virtual environment; does nothing when requirements are unchanged."""
    if not PYTHON.exists():
        print("Создаю виртуальное окружение .venv ...", flush=True)
        subprocess.run([sys.executable, "-m", "venv", str(VENV)], check=True)

    # The dev file includes the main one, so a change in either means a new install.
    wanted = "".join((ROOT / name).read_text(encoding="utf-8")
                     for name in ("requirements.txt", "requirements-dev.txt"))
    stamp = VENV / f"{requirements}.installed"
    if stamp.exists() and stamp.read_text(encoding="utf-8") == wanted:
        return

    print(f"Устанавливаю зависимости из {requirements} ...", flush=True)
    # Environments created by other tools (uv, for example) may come without pip.
    subprocess.run([str(PYTHON), "-m", "ensurepip"], check=True, stdout=subprocess.DEVNULL)
    subprocess.run([str(PYTHON), "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                    "-r", str(ROOT / requirements)], check=True)
    stamp.write_text(wanted, encoding="utf-8")


def read_port() -> int:
    value = os.environ.get("PORT", "8000")
    if not value.isdigit() or not 0 < int(value) < 65536:
        sys.exit(f"Некорректный порт PORT={value}: нужно число от 1 до 65535.")
    port = int(value)
    with socket.socket() as probe:
        probe.settimeout(1)
        if probe.connect_ex((HOST, port)) == 0:
            sys.exit(f"Порт {port} уже занят. Остановите занявшую его программу "
                     "или задайте другой порт в переменной окружения PORT.")
    return port


def run_tests() -> int:
    install("requirements-dev.txt")
    return subprocess.run([str(PYTHON), "-m", "pytest", "-q"], cwd=ROOT).returncode


def run_server() -> int:
    port = read_port()
    install("requirements.txt")
    print(f"\nОткройте в браузере: http://{HOST}:{port}\nОстановить: Ctrl+C\n", flush=True)
    return subprocess.run([str(PYTHON), "-m", "uvicorn", "app.main:create_app", "--factory",
                           "--host", HOST, "--port", str(port)], cwd=ROOT).returncode


def main() -> int:
    if sys.version_info < (3, 9):
        sys.exit("Нужен Python 3.9 или новее, сейчас " + sys.version.split()[0])
    parser = argparse.ArgumentParser(description="EXPIM launcher")
    parser.add_argument("--test", action="store_true", help="run the test suite")
    args = parser.parse_args()
    try:
        return run_tests() if args.test else run_server()
    except subprocess.CalledProcessError:
        sys.exit("Не удалось подготовить окружение, причина указана выше. Проверьте интернет; "
                 "на Debian/Ubuntu может понадобиться пакет python3-venv.")
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
