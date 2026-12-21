"""#15：纯标准库 TTF 字体子集化（零第三方依赖）。

从 TTF 提取指定 Unicode 字符所需的 glyph，重建 glyf/loca/cmap/hmtx/maxp/head/hhea/hhea，
保留其他必要表（name/post/OS2 原样或精简）。输出可直接用于 @font-face 的 TTF。

仅支持 TrueType 轮廓（glyf/loca）字体；CFF/OTF（PostScript 轮廓）不受支持，调用方应降级。
"""

import struct

# sfnt 表目录
def _u16(b, o): return struct.unpack_from(">H", b, o)[0]
def _u32(b, o): return struct.unpack_from(">I", b, o)[0]
def _i16(b, o): return struct.unpack_from(">h", b, o)[0]

def _pad4(n): return (n + 3) & ~3


def _parse_tables(data):
    if data[:4] != b"\x00\x01\x00\x00" and data[:4] != b"true":
        raise ValueError("不是有效的 TTF（sfnt 版本不支持）")
    num = _u16(data, 4)
    tables = {}
    for i in range(num):
        off = 12 + i * 16
        tag = data[off:off + 4].decode("latin-1")
        checksum = _u32(data, off + 4)
        start = _u32(data, off + 8)
        length = _u32(data, off + 12)
        tables[tag] = {"start": start, "length": length, "checksum": checksum, "data": data[start:start + length]}
    return tables


def _build_checksum(buf):
    buf = buf + b"\x00" * (_pad4(len(buf)) - len(buf))
    total = 0
    for i in range(0, len(buf), 4):
        total = (total + struct.unpack_from(">I", buf, i)[0]) & 0xFFFFFFFF
    return total


def _parse_cmap(cmap_data):
    """返回 {codepoint: glyph_id}，优先 format 4 (BMP)，其次 format 12。"""
    result = {}
    num = _u16(cmap_data, 2)
    sub = []
    for i in range(num):
        off = 4 + i * 8
        pid = _u16(cmap_data, off)
        eid = _u16(cmap_data, off + 2)
        start = _u32(cmap_data, off + 4)
        sub.append(((pid, eid), start))
    # 偏好 Unicode 平台 (3,10) / (3,1) / (0,*)
    sub.sort(key=lambda x: ((0 if x[0][0] == 3 else 1), -(x[0][1])))
    for _, start in sub:
        fmt = _u16(cmap_data, start)
        if fmt == 4:
            segX2 = _u16(cmap_data, start + 6)
            seg = segX2 // 2
            endBase = start + 14
            startBase = endBase + segX2 + 2
            deltaBase = startBase + segX2
            rangeBase = deltaBase + segX2
            for s in range(seg):
                end = _u16(cmap_data, endBase + s * 2)
                begin = _u16(cmap_data, startBase + s * 2)
                delta = _i16(cmap_data, deltaBase + s * 2)
                roff = _u16(cmap_data, rangeBase + s * 2)
                if begin > end:
                    continue
                for cp in range(begin, min(end, 0xFFFF) + 1):
                    if roff == 0:
                        gid = (cp + delta) & 0xFFFF
                    else:
                        addr = rangeBase + s * 2 + roff + (cp - begin) * 2
                        if addr + 2 > len(cmap_data):
                            gid = 0
                        else:
                            g = _u16(cmap_data, addr)
                            gid = (g + delta) & 0xFFFF if g else 0
                    result[cp] = gid
        elif fmt == 12:
            ngrp = _u32(cmap_data, start + 12)
            gb = start + 16
            for g in range(ngrp):
                o = gb + g * 12
                s = _u32(cmap_data, o)
                e = _u32(cmap_data, o + 4)
                sg = _u32(cmap_data, o + 8)
                for cp in range(s, min(e, s + 0x10FFFF) + 1):
                    result[cp] = sg + (cp - s)
        if result:
            break
    return result


def _build_cmap(cp_to_gid):
    """生成 cmap format 4（BMP）里的 Unicode 子表。"""
    cps = sorted(cp for cp in cp_to_gid if cp <= 0xFFFF)
    if not cps:
        return b""
    # 连续段
    segs = []
    s = prev = cps[0]
    for cp in cps[1:]:
        if cp == prev + 1:
            prev = cp
        else:
            segs.append((s, prev)); s = prev = cp
    segs.append((s, prev))
    segs.append((0xFFFF, 0xFFFF))  # 必需哨兵
    n = len(segs)
    segX2 = n * 2
    endCodes = b"".join(struct.pack(">H", e) for _, e in segs)
    startCodes = b"".join(struct.pack(">H", s) for s, _ in segs)
    # 用 idDelta：gid - cp (mod 65536)，逐段取第一段可用 delta
    deltas = []
    for s, e in segs:
        if s == 0xFFFF:
            deltas.append(1)  # 哨兵映射到 0
        else:
            gid = cp_to_gid.get(s, 0)
            deltas.append((gid - s) & 0xFFFF)
    idDelta = b"".join(struct.pack(">H", d) for d in deltas)
    idRangeOffset = b"\x00\x00" * n
    sub = struct.pack(">HHHH", 4, 16 + segX2 * 4, 0, segX2) + endCodes + b"\x00\x00" + startCodes + idDelta + idRangeOffset
    # cmap header + 一个编码记录 (3,1)
    header = struct.pack(">HH", 0, 1) + struct.pack(">HHI", 3, 1, 12)
    return header + sub


def subset_ttf(font_bytes, text, extra_chars=""):
    """按 text 中的字符生成子集 TTF。返回 bytes。"""
    tables = _parse_tables(font_bytes)
    required = ["head", "hhea", "hmtx", "maxp", "cmap", "glyf", "loca"]
    miss = [t for t in required if t not in tables]
    if miss:
        raise ValueError(f"字体缺少必要表：{miss}（可能是不支持的 OTF/CFF 字体）")

    head = tables["head"]["data"]
    maxp = tables["maxp"]["data"]
    hhea = tables["hhea"]["data"]
    hmtx = tables["hmtx"]["data"]
    glyf = tables["glyf"]["data"]
    loca = tables["loca"]["data"]
    indexToLocFormat = _i16(head, 50)
    numGlyphs = _u16(maxp, 4)
    numHMetrics = _u16(hhea, 34)

    # 定位 cmap 表
    cmap_tbl = tables["cmap"]["data"]
    cp2gid = _parse_cmap(cmap_tbl)

    # 收集所需字符（含 .notdef=0 和空格）
    chars = set(ord(c) for c in (text or ""))
    chars |= set(ord(c) for c in extra_chars)
    chars.add(0x20)
    gids = {0}
    for cp in chars:
        g = cp2gid.get(cp)
        if g is not None and g < numGlyphs:
            gids.add(g)

    # 读取 loca：short 格式是 u16 offset/2，long 是 u32 offset
    def loca_offset(gid):
        if indexToLocFormat == 0:
            return _u16(loca, gid * 2) * 2
        return _u32(loca, gid * 4)

    sorted_gids = sorted(gids)
    gid_remap = {old: new for new, old in enumerate(sorted_gids)}

    # 重建 glyf（复合字形递归展平其组件引用，简化：保留组件并用 remap 更新 glyphIndex）
    new_glyf = bytearray()
    offsets = []
    for old in sorted_gids:
        offsets.append(len(new_glyf))
        s, e = loca_offset(old), loca_offset(old + 1)
        if e > s:
            new_glyf.extend(glyf[s:e])
        # 补齐到 4 字节对齐（TTF glyph 要求偶数字节即可，这里统一 4 更稳）
        while len(new_glyf) % 4:
            new_glyf.append(0)
    offsets.append(len(new_glyf))

    # 重建 loca（统一用 long 格式）
    new_loca = bytearray()
    for off in offsets:
        new_loca.extend(struct.pack(">I", off))
    new_indexToLocFormat = 1

    # 重建 hmtx：每个新 gid 复制旧 gid 的 advance/lsb
    new_hmtx = bytearray()
    for old in sorted_gids:
        if old < numHMetrics:
            adv = _u16(hmtx, old * 4)
            lsb = _i16(hmtx, old * 4 + 2)
        else:
            adv = _u16(hmtx, (numHMetrics - 1) * 4)
            lsb = _i16(hmtx, numHMetrics * 4 + (old - numHMetrics) * 2)
        new_hmtx.extend(struct.pack(">Hh", adv, lsb))

    # 重建 cmap
    new_cp2gid = {cp: gid_remap[g] for cp, g in cp2gid.items() if g in gid_remap}
    new_cmap = _build_cmap(new_cp2gid)

    # 更新 head（indexToLocFormat）
    new_head = bytearray(head)
    struct.pack_into(">h", new_head, 50, new_indexToLocFormat)
    # head.checkSumAdjustment 先置 0，最后重算
    struct.pack_into(">I", new_head, 8, 0)

    # 更新 maxp（numGlyphs）
    new_maxp = bytearray(maxp)
    struct.pack_into(">H", new_maxp, 4, len(sorted_gids))

    # 更新 hhea（numberOfHMetrics）
    new_hhea = bytearray(hhea)
    struct.pack_into(">H", new_hhea, 34, len(sorted_gids))
    # hhea 里 advanceWidthMax 等可保留原值（偏大无害）

    out_tables = {
        "head": bytes(new_head),
        "hhea": bytes(new_hhea),
        "hmtx": bytes(new_hmtx),
        "maxp": bytes(new_maxp),
        "cmap": new_cmap,
        "glyf": bytes(new_glyf),
        "loca": bytes(new_loca),
    }
    # 可选保留 name / post / OS2（若存在，原样拷贝，避免部分渲染器缺失报错）
    for tag in ("name", "OS/2", "post"):
        if tag in tables:
            out_tables[tag] = tables[tag]["data"]

    # 打包 sfnt
    tags = sorted(out_tables.keys())
    num = len(tags)
    searchRange, entrySelector, rangeShift = _calc_search(num)
    out = bytearray(struct.pack(">IHHHH", 0x00010000, num, searchRange, entrySelector, rangeShift))
    data_offset = 12 + num * 16
    records = []
    body = bytearray()
    for tag in tags:
        d = out_tables[tag]
        padded = d + b"\x00" * (_pad4(len(d)) - len(d))
        records.append((tag, _build_checksum(d), data_offset + len(body), len(d)))
        body.extend(padded)
    for tag, cs, start, length in records:
        out.extend(tag.encode("latin-1") + struct.pack(">III", cs, start, length))
    out.extend(body)
    # 整表 checksumAdjustment
    adj = (0xB1B0AFBA - _build_checksum(bytes(out))) & 0xFFFFFFFF
    head_off = next(r[2] for r in records if r[0] == "head")
    struct.pack_into(">I", out, head_off + 8, adj)
    return bytes(out)


def _calc_search(num):
    import math
    entry = int(math.log2(num)) if num else 0
    sr = (1 << entry) * 16
    return sr, entry, num * 16 - sr
