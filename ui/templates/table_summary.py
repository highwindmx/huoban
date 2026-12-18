# 活板表格模板 · 分组汇总
# 输入：HUOBAN_INPUT（数据缓存 JSON：{columns, rows}，rows 为二维数组）
# 输出：HUOBAN_OUTPUT（table JSON：{title, columns:[{key,title,type}], rows:[{...}]}）
# 产出列：分组列 + 各数值列合计（<key>_sum）+ count + share（首个数值列占比）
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
        raise SystemExit("表格汇总：输入缺少列或行")

    used = set()
    keys = [safe_key(c, i, used) for i, c in enumerate(columns)]
    group_i = 0
    num_cols = []
    for i in range(1, len(columns)):
        vals = [to_num(r[i]) for r in rows if i < len(r)]
        nonempty = [v for v in vals if v is not None]
        if nonempty and len(nonempty) >= max(1, len([v for v in vals if v is not None or str(r[i]).strip()])):
            num_cols.append(i)
    if not num_cols:
        # 没有数值列时退化为计数汇总
        num_cols = []

    groups = {}
    order = []
    for r in rows:
        g = str(r[group_i]) if group_i < len(r) else ""
        if g not in groups:
            groups[g] = {"count": 0, "nums": [0.0 for _ in num_cols]}
            order.append(g)
        groups[g]["count"] += 1
        for j, ci in enumerate(num_cols):
            v = to_num(r[ci] if ci < len(r) else None)
            if v is not None:
                groups[g]["nums"][j] += v

    cols = [{"key": keys[group_i], "title": str(columns[group_i]), "type": "text"}]
    for ci in num_cols:
        cols.append({"key": keys[ci] + "_sum", "title": f"{columns[ci]}（合计）", "type": "number"})
    cols.append({"key": "count", "title": "条数", "type": "number"})
    total_first = sum(g["nums"][0] for g in groups.values()) if num_cols else 0.0
    if num_cols:
        cols.append({"key": "share", "title": "占比", "type": "number"})

    out_rows = []
    for gname in order:
        g = groups[gname]
        item = {keys[group_i]: gname}
        for j, ci in enumerate(num_cols):
            item[keys[ci] + "_sum"] = round(g["nums"][j], 4)
        item["count"] = g["count"]
        if num_cols:
            item["share"] = round(g["nums"][0] / total_first, 4) if total_first else 0.0
        out_rows.append(item)

    result = {
        "title": os.environ.get("HUOBAN_TITLE") or "分组汇总",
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
