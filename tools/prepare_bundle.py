"""P8 打包前准备：拉取 Python 嵌入式运行时并暂存 sidecar / 示例到 src-tauri/resources。

用法：python tools/prepare_bundle.py [--force]
产物（均已被 .gitignore 忽略，不进仓库，但会随 Tauri 安装包分发）：
  src-tauri/resources/python/     Python 3.13 嵌入式发行版（python.exe + 标准库 zip）
  src-tauri/resources/sidecar/    sidecar/*.py（main / pptx_writer / importer / fontsubset）
  src-tauri/resources/examples/   demo.hb + data/sales.csv
下载的 zip 缓存在 .cache/，重复执行不重复下载（--force 强制重下）。
"""

import argparse
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PY_VER = "3.13.14"
PY_ZIP = f"python-{PY_VER}-embed-amd64.zip"
# 优先国内镜像（python.org 直连常超时），最后回退官方
PY_URLS = [
    f"https://mirrors.huaweicloud.com/python/{PY_VER}/{PY_ZIP}",
    f"https://registry.npmmirror.com/-/binary/python/{PY_VER}/{PY_ZIP}",
    f"https://www.python.org/ftp/python/{PY_VER}/{PY_ZIP}",
]
CACHE = ROOT / ".cache" / PY_ZIP
RES = ROOT / "src-tauri" / "resources"


def download(force: bool = False) -> Path:
    if CACHE.exists() and not force and CACHE.stat().st_size > 5_000_000:
        print(f"使用缓存: {CACHE} ({CACHE.stat().st_size // 1024} KB)")
        return CACHE
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CACHE.with_suffix(".part")
    last_err = None
    for url in PY_URLS:
        try:
            print(f"下载 {url} ...")
            req = urllib.request.Request(url, headers={"User-Agent": "huoban-prepare/1.0"})
            with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as f:
                total = int(resp.headers.get("Content-Length") or 0)
                got = 0
                while True:
                    chunk = resp.read(64 * 1024)
                    if not chunk:
                        break
                    f.write(chunk)
                    got += len(chunk)
                    if total:
                        print(f"\r  {got * 100 // total}% ({got // 1024} KB)", end="", flush=True)
            print()
            if tmp.stat().st_size < 5_000_000:
                raise RuntimeError(f"文件过小: {tmp.stat().st_size} bytes")
            tmp.replace(CACHE)
            return CACHE
        except Exception as exc:  # noqa: BLE001 - 依次尝试镜像
            last_err = exc
            print(f"\n  失败: {exc}")
            tmp.unlink(missing_ok=True)
    raise SystemExit(f"下载 Python 嵌入式包失败（已尝试 {len(PY_URLS)} 个源）: {last_err}")


def copy_tree_files(src: Path, dst: Path) -> None:
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="强制重新下载 Python 嵌入式包")
    args = ap.parse_args()

    if not sys.version_info[:2] == (3, 13):
        print(f"提示：本脚本用当前 Python 生成资源，不影响包内运行时（{PY_VER}）")

    zip_path = download(args.force)

    # 1) 解压嵌入式 Python
    py_dir = RES / "python"
    if py_dir.exists():
        shutil.rmtree(py_dir)
    py_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(py_dir)
    py_exe = py_dir / "python.exe"
    if not py_exe.exists():
        sys.exit(f"解压失败：{py_exe} 不存在")

    # 2) sidecar 脚本：sidecar/ 是唯一源码目录，resources/sidecar/ 每次打包前整体重建，避免遗留旧文件
    sidecar_dir = RES / "sidecar"
    if sidecar_dir.exists():
        shutil.rmtree(sidecar_dir)
    sidecar_dir.mkdir(parents=True, exist_ok=True)
    for src in sorted((ROOT / "sidecar").glob("*.py")):
        shutil.copy2(src, sidecar_dir / src.name)

    # 3) 示例（打包后可一键打开，CSV 路径相对 demo.hb 目录解析）与 4 套内置模板
    ex_dir = RES / "examples"
    (ex_dir / "data").mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "examples" / "demo.hb", ex_dir / "demo.hb")
    shutil.copy2(ROOT / "examples" / "data" / "sales.csv", ex_dir / "data" / "sales.csv")
    tpl_src = ROOT / "examples" / "templates"
    tpl_dir = RES / "templates"
    if tpl_dir.exists():
        shutil.rmtree(tpl_dir)
    tpl_dir.mkdir(parents=True, exist_ok=True)
    if tpl_src.exists():
        for hb in sorted(tpl_src.glob("*.hb")):
            shutil.copy2(hb, tpl_dir / hb.name)

    # 4) 清掉 ui 下 __pycache__，避免被打进前端资源
    for pc in (ROOT / "ui").rglob("__pycache__"):
        shutil.rmtree(pc, ignore_errors=True)

    total = sum(p.stat().st_size for p in RES.rglob("*") if p.is_file())
    files = sum(1 for p in RES.rglob("*") if p.is_file())
    print(f"资源就绪: {RES}（{files} 个文件，共 {total / 1024 / 1024:.1f} MB）")
    print(f"  python: {py_exe.relative_to(ROOT)} ({PY_VER})")
    print(f"  sidecar: {(sidecar_dir / 'main.py').relative_to(ROOT)}")
    print(f"  examples: {(ex_dir / 'demo.hb').relative_to(ROOT)}")
    print(f"  templates: {tpl_dir.relative_to(ROOT)} ({len(list(tpl_dir.glob('*.hb')))} 套)")


if __name__ == "__main__":
    main()
