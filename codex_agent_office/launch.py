"""Start one Agent Office per user data directory, or open its running instance."""

import argparse
import http.client
import json
import os
import sqlite3
import sys
import webbrowser
from contextlib import closing
from pathlib import Path

from . import __version__
from .office import APP, PORT, Server, instance_key
from .project import HOME
from .workspaces import INBOX, path_key, project_folder


def data_folder():
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share")
    return base / "CodexAgentOffice" / "projects"


def existing(port, instance=None):
    try:
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=1.0)) as client:
            client.request("GET", "/api/health")
            check = json.loads(client.getresponse().read(4096))
        return (
            isinstance(check, dict)
            and check.get("app") == APP
            and check.get("version") == __version__
            and (instance is None or check.get("instance") == instance)
        )
    except (OSError, ValueError, http.client.HTTPException):
        return False


def add_to_server(port, root):
    with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=6)) as client:
        body = json.dumps(dict(action="add", value=str(root))).encode()
        client.request(
            "POST", "/api/folders", body, {"X-Office": "local", "Origin": f"http://127.0.0.1:{port}"}
        )
        response = client.getresponse()
        result = json.loads(response.read())
        if response.status != 200 or result.get("key") != path_key(root):
            raise RuntimeError(result.get("error", "无法添加项目"))


def check(data_root, root=None):
    """Read indices without registering shortcuts or touching projects."""
    from collections import Counter
    from .project import Directory
    from .workspaces import Catalog

    if root:
        directory = Directory(root)
        catalog = Catalog(directory)
    else:
        catalog = Catalog(Directory(data_root), data_root.parent / "folders.json")
    try:
        result = catalog.snapshot()
        if result["source"] not in ("ready", "logs"):
            raise RuntimeError("没有找到可读的本地会话索引，请确认 CODEX_HOME 或在 Codex 中开始会话。")
        if root:
            print(Counter(r["kind"] for r in directory.read().values()))
        else:
            projects = sum(p["key"] != INBOX for p in result["projects"])
            print(f"Agent Office {__version__} · {projects} 个项目 · {len(result['threads'])} 个主会话")
        return 0
    except (OSError, RuntimeError, ValueError, sqlite3.Error) as exc:
        print(str(exc), file=sys.stderr)
        return 1


def main(argv=None):
    parser = argparse.ArgumentParser(description="Agent Office · 本机 Codex 会话办公室")
    parser.add_argument("folder", nargs="?", help="可选的项目目录，也可以把文件夹拖到程序上")
    parser.add_argument("--project", help="打开指定的本机项目目录")
    parser.add_argument("--port", type=int, default=PORT, help="起始端口，指定 0 由系统选择")
    parser.add_argument("--no-browser", action="store_true", help="只启动本机服务")
    parser.add_argument("--check", action="store_true", help="只读检查项目和会话索引")
    parser.add_argument("--demo", action="store_true", help="直接打开独立示例")
    parser.add_argument("--version", action="version", version=f"Agent Office {__version__}")
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535:
        raise ValueError("端口范围为 0 到 65535。")
    if args.folder and args.project:
        raise ValueError("每次只打开一个文件夹。")
    root = project_folder(args.folder or args.project) if args.folder or args.project else None
    data = data_folder()
    if args.check:
        return check(data, root)
    for port in range(args.port, min(args.port + 10, 65536)):
        try:
            server = Server(port, data_root=data)
            port = server.server_port
            break
        except OSError:
            if existing(port, instance_key(HOME, data)):
                server = None
                break
    else:
        raise RuntimeError("本机端口均不可用。请指定其他 --port 后再启动。")
    try:
        url = f"http://127.0.0.1:{port}/"
        if root:
            if server:
                server.catalog.change("add", str(root))
            else:
                add_to_server(port, root)
            url += f"p/{path_key(root)}/?view=hall"
        elif args.demo:
            url += "p/demo/"
        if sys.stdout:
            print(url, flush=True)
        if not args.no_browser and not webbrowser.open(url):
            if sys.platform == "win32":
                import ctypes

                ctypes.windll.user32.MessageBoxW(0, "请在浏览器打开 " + url, "Agent Office", 64)
        if server:
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
    finally:
        if server:
            server.server_close()
    return 0


def run():
    try:
        sys.exit(main())
    except Exception as exc:
        if sys.stderr:
            raise
        import ctypes

        ctypes.windll.user32.MessageBoxW(0, str(exc), "Agent Office · 启动失败", 16)
        sys.exit(1)
