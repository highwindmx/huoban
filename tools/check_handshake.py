"""P0 握手自验：直接对 sidecar 发 hello 并断言响应结构。

用法：python tools/check_handshake.py
退出码 0 = 通过，非 0 = 失败。
"""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIDECAR = ROOT / "sidecar" / "main.py"


def main() -> int:
    req = {"id": 1, "method": "hello", "params": {"who": "check"}}
    proc = subprocess.run(
        [sys.executable, str(SIDECAR)],
        input=json.dumps(req) + "\n",
        text=True,
        capture_output=True,
        timeout=15,
    )
    if proc.returncode != 0:
        print(f"[FAIL] sidecar 退出码 {proc.returncode}: {proc.stderr}")
        return 1

    try:
        resp = json.loads(proc.stdout.strip().splitlines()[0])
    except Exception as exc:
        print(f"[FAIL] 响应解析失败: {exc}; 原始: {proc.stdout!r}")
        return 1

    assert resp.get("ok") is True, f"[FAIL] ok != true: {resp}"
    assert resp.get("id") == 1, f"[FAIL] id 不匹配: {resp}"
    result = resp.get("result", {})
    assert result.get("hello") == "from sidecar", f"[FAIL] hello: {result}"
    assert result.get("who") == "check", f"[FAIL] who: {result}"

    print("[PASS] sidecar hello 握手往返正常")
    assert result.get("engine") == "huoban-sidecar-p3", f"[FAIL] engine: {result}"
    print(f"  engine = {result.get('engine')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
