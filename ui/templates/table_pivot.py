# 活板表格模板 · 行列透视
# 行 = 第 1 列分类，列 = 第 2 个分类列（或第 2 列），值 = 首个数值列求和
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
    if len(columns) < 2 or not rows:
        raise SystemExit("表格透视：至少需要两列与一行数据")
    used = set()
    keys = [safe_key(c, i, used) for i, c in enumerate(columns)]

    row_i, col_i = 0, 1
    value_i = None
    for i in range(len(columns)):
        if i in (row_i, col_i):
            continue
        vals = [to_num(r[i]) for r in rows if i < len(r) and to_num(r[i]) is not None]
        if vals:
            value_i = i
            break
    if value_i is None:
        value_i = col_i
        col_i = 1 if value_i != 1 else 0

    pivots = []
    seen = set()
    for r in rows:
        p = str(r[col_i]) if col_i < len(r) else ""
        if p not in seen:
            seen.add(p)
            pivots.append(p)

    col_keys = {}
    for i, p in enumerate(pivots):
        k = safe_key(f"p_{p}", i, used)
        col_keys[p] = k

    data = {}
    for r in rows:
        rk = str(r[row_i]) if row_i < len(r) else ""
        pk = str(r[col_i]) if col_i < len(r) else ""
        v = to_num(r[value_i] if value_i < len(r) else None)
        data.setdefault(rk, {p: 0.0 for p in pivots})
        if v is not None:
            data[rk][pk] = data[rk].get(pk, 0.0) + v

    cols = [{"key": keys[row_i], "title": str(columns[row_i]), "type": "text"}]
    for p in pivots:
        cols.append({"key": col_keys[p], "title": p, "type": "number"})
    out_rows = []
    for rk, vals in data.items():
        item = {keys[row_i]: rk}
        for p in pivots:
            item[col_keys[p]] = round(vals.get(p, 0.0), 4)
        out_rows.append(item)

    result = {
        "title": os.environ.get("HUOBAN_TITLE") or "行列透视",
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
