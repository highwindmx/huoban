# 活板表格模板 · 透传（最小骨架：读输入 → 写同构 table JSON）
import json
import os
import re


def safe_key(name, idx, used):
    base = re.sub(r"[^0-9A-Za-z_]", "_", str(name).strip())
    if not base or not re.match(r"^[A-Za-z_]", base):
        base = f"c{idx + 1}"
    base = base[:36] or f"c{idx + 1}"
    key, n = base, 2
    while key in used:
        key = f"{base}_{n}"
        n += 1
    used.add(key)
    return key


def main():
    with open(os.environ["HUOBAN_INPUT"], encoding="utf-8") as f:
        cache = json.load(f)
    columns = cache.get("columns") or []
    rows = cache.get("rows") or []
    used = set()
    keys = [safe_key(c, i, used) for i, c in enumerate(columns)]
    cols = [{"key": keys[i], "title": str(columns[i]), "type": "text"} for i in range(len(columns))]
    out_rows = []
    for r in rows:
        item = {}
        for i in range(len(columns)):
            item[keys[i]] = r[i] if i < len(r) else ""
        out_rows.append(item)
    result = {
        "title": os.environ.get("HUOBAN_TITLE") or "数据表格",
        "columns": cols,
        "rows": out_rows,
        "truncated": False,
    }
    out_path = os.environ["HUOBAN_OUTPUT"]
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)


if __name__ == "__main__":
    main()
