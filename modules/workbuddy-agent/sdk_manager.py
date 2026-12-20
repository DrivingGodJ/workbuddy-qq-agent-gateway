"""Native desktop controls for the gateway's own CodeBuddy SDK environment."""
from __future__ import annotations

import importlib.metadata
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

PACKAGE = "codebuddy-agent-sdk"
ROOT = Path(sys.prefix) / "qq-sdk"
INDEX = "https://pypi.org/simple"


def selected() -> Path | None:
    try:
        name = (ROOT / "active").read_text(encoding="ascii").strip()
        candidate = ROOT / name
        if re.fullmatch(r"sdk-[a-z0-9_]+", name) and (candidate / "codebuddy_agent_sdk" / "__init__.py").is_file():
            return candidate
    except (OSError, UnicodeError):
        pass
    return None


def activate(cli: str) -> str:
    """Read the validated selection only on bridge startup, never during a turn."""
    directory = selected()
    if directory:
        sys.path.insert(0, str(directory))
        if sys.platform == "win32" and Path(cli).name.lower() == "codebuddy-headless.exe":
            cli = str(directory / "codebuddy_agent_sdk" / "bin" / "codebuddy-headless.exe")
    return cli


def prune_inactive() -> None:
    # Only at bridge startup. Never prune a download that is being staged.
    keep = selected()
    for path in ROOT.glob("sdk-*"):
        try:
            if (path != keep and not path.is_symlink() and
                    time.time() - (path / ".gateway-verified").stat().st_mtime > 86400):
                shutil.rmtree(path, ignore_errors=True)
        except OSError:
            continue


def pip(*args: str, timeout: int = 300) -> str:
    result = subprocess.run(
        [sys.executable, "-I", "-X", "utf8", "-m", "pip", "--isolated", "--disable-pip-version-check",
         "install", "-q", "--index-url", INDEX, "--only-binary=:all:", "--retries", "1", "--timeout", "25", *args],
        capture_output=True, encoding="utf-8", timeout=timeout, check=True)
    return result.stdout


def resolve() -> tuple[str, str]:
    # Let pip apply Python and wheel platform tags and ignore yanked / prerelease builds.
    report = json.loads(pip("--dry-run", "--ignore-installed", "--no-deps", "--report", "-",
                            PACKAGE + ">=0.3.267", timeout=75))
    item, = report["install"]
    version = item["metadata"]["version"]
    download = item["download_info"]
    url = urlsplit(download["url"])
    digest = download["archive_info"]["hashes"]["sha256"]
    if (item.get("is_yanked") or url.scheme != "https" or url.hostname != "files.pythonhosted.org"
            or not url.path.endswith(".whl") or not re.fullmatch(r"\d+\.\d+\.\d+", version)
            or not re.fullmatch(r"[a-f0-9]{64}", digest)):
        raise ValueError("unexpected SDK wheel")
    return version, f"{PACKAGE}=={version} --hash=sha256:{digest}"


def windows_lock(source: Path, output: Path) -> None:
    _, pin = resolve()
    lines = source.read_text(encoding="utf-8").splitlines()
    output.write_text("\n".join(pin if line.startswith(PACKAGE + "==") else line for line in lines) + "\n",
                      encoding="utf-8")


def validate(directory: Path, version: str) -> None:
    probe = """
import sys, pathlib
sys.path.insert(0, sys.argv[1])
import codebuddy_agent_sdk as sdk
from codebuddy_agent_sdk import (CodeBuddySDKClient, CodeBuddyAgentOptions, AssistantMessage,
    ResultMessage, TextBlock, ErrorMessage, PermissionResultAllow, PermissionResultDeny, HookMatcher, query)
base = pathlib.Path(sys.argv[1]).resolve()
if not pathlib.Path(sdk.__file__).resolve().is_relative_to(base) or sdk.__version__ != sys.argv[2]:
    raise RuntimeError("SDK version mismatch")
if sys.platform == 'win32' and not (base / 'codebuddy_agent_sdk/bin/codebuddy-headless.exe').is_file():
    raise RuntimeError("missing headless CLI")
CodeBuddyAgentOptions(mcp_servers={}, env={}, extra_args={"strict-mcp-config": None})
"""
    subprocess.run([sys.executable, "-I", "-c", probe, str(directory), version],
                   capture_output=True, check=True, timeout=30)


def stage(version: str, pin: str) -> None:
    if sys.prefix == sys.base_prefix:
        raise RuntimeError("virtual environment required")
    ROOT.mkdir(exist_ok=True, mode=0o700)
    directory = Path(tempfile.mkdtemp(prefix="sdk-", dir=ROOT))
    try:
        with tempfile.TemporaryDirectory(dir=ROOT) as temp:
            lock = Path(temp) / "sdk.txt"
            lock.write_text(pin + "\n", encoding="ascii")
            # Reuse the gateway's existing dependencies. Do not replace a running Windows executable.
            pip("--require-hashes", "--no-deps", "--no-compile", "--target", str(directory), "-r", str(lock))
            validate(directory, version)
            (directory / ".gateway-verified").touch()
            marker = Path(temp) / "active"
            marker.write_text(directory.name, encoding="ascii")
            os.replace(marker, ROOT / "active")
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise


def main(args: list[str]) -> None:
    if len(args) == 3 and args[0] == "lock":
        windows_lock(Path(args[1]), Path(args[2]))
        return
    if args not in (["check"], ["install"], ["restore"]):
        raise ValueError("invalid operation")
    base = importlib.metadata.version(PACKAGE)
    if args == ["restore"]:
        (ROOT / "active").unlink(missing_ok=True)
        print(f"已选择初始 SDK {base}，重启网关后生效。")
        return
    activate("")
    current = importlib.metadata.version(PACKAGE)
    latest, pin = resolve()
    if tuple(map(int, latest.split("."))) <= tuple(map(int, current.split("."))):
        print(f"已选 SDK {current}，无需更新。")
    elif args == ["check"]:
        print(f"已选 SDK {current}，可更新到 {latest}。")
    else:
        stage(latest, pin)
        print(f"SDK {latest} 已通过验证，重启网关后生效。")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception:
        print("SDK 操作失败，原环境已保留。请检查网络、磁盘空间与网关 Python 环境。", file=sys.stderr)
        sys.exit(1)
