# 活板表格模板 · 派生列
# 透传全部原列，并为第一个数值列生成「较上行变化」change（首行为空）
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


def to_num(v):
    try:
        if v is None or str(v).strip() == "":
            return None
        return float(v)
    except (TypeError, ValueError):
        return None


def main():
    with open(os.environ["HUOBAN_INPUT"], encoding="utf-8") as f:
        cache = json.load(f)
    columns = cache.get("columns") or []
    rows = cache.get("rows") or []
    if not columns or not rows:
        raise SystemExit("派生列：输入缺少列或行")
    used = set()
    keys = [safe_key(c, i, used) for i, c in enumerate(columns)]

    num_i = None
    for i in range(len(columns)):
        if any(to_num(r[i]) is not None for r in rows if i < len(r)):
            num_i = i
            break

    cols = [{"key": keys[i], "title": str(columns[i]),
             "type": "number" if num_i == i else "text"} for i in range(len(columns))]
    if num_i is not None:
        dkey = safe_key("change", len(columns), used)
        cols.append({"key": dkey, "title": "较上行变化", "type": "number"})

    out_rows = []
    prev = None
    for r in rows:
        item = {}
        for i in range(len(columns)):
            v = r[i] if i < len(r) else ""
            if i == num_i:
                n = to_num(v)
                item[keys[i]] = round(n, 4) if n is not None else ""
            else:
                item[keys[i]] = v
        if num_i is not None:
            cur = to_num(r[num_i] if num_i < len(r) else None)
            item[dkey] = round(cur - prev, 4) if (cur is not None and prev is not None) else ""
            if cur is not None:
                prev = cur
        out_rows.append(item)

    result = {
        "title": os.environ.get("HUOBAN_TITLE") or "派生列",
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
