"""Cross-platform management script for Vritthi (start, stop, test, package, reset, openapi)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def python_exe() -> str:
    win_venv = os.path.join(ROOT, ".venv", "Scripts", "python.exe")
    posix_venv = os.path.join(ROOT, ".venv", "bin", "python")
    if os.path.isfile(win_venv):
        return win_venv
    if os.path.isfile(posix_venv):
        return posix_venv
    return sys.executable


def run(cmd: list[str], *, env_extra: dict[str, str] | None = None, cwd: str = ROOT) -> int:
    env = os.environ.copy()
    if env_extra:
        env.update(env_extra)
    proc = subprocess.run(cmd, cwd=cwd, env=env)
    return proc.returncode


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: python scripts/vritthi.py <start|stop|test|package|reset|openapi>")
        return 1

    action = sys.argv[1].lower()
    py = python_exe()

    if action == "start":
        return run(["docker", "compose", "up", "-d", "--build"])
    if action == "stop":
        return run(["docker", "compose", "down"])
    if action == "test":
        code = run([py, "-m", "pytest", "backend/tests", "-v"], env_extra={"PYTHONPATH": os.path.join(ROOT, "backend")})
        if code != 0:
            return code
        code = run(["node", "--test", "tests/extension_popup.test.mjs", "tests/cloudflare_worker.test.mjs"])
        if code != 0:
            return code
        return run([py, "scripts/check_secrets.py", "--all"])
    if action == "openapi":
        return run([py, "-c", "import scripts.build_release as b; print('OpenAPI:', b.generate_openapi_spec())"])
    if action == "package":
        return run([py, "scripts/build_release.py"])
    if action == "reset":
        print("Resetting local SQLite data and Docker volume...")
        run(["docker", "compose", "down", "-v"])
        data_dir = os.path.join(ROOT, "data")
        if os.path.isdir(data_dir):
            shutil.rmtree(data_dir)
        print("Data reset complete.")
        return 0

    print(f"Unknown action: {action}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
