"""生成活板 icon：活字字盘 2×2（文/图/表 + 空格待排）。

输出：src-tauri/icons/icon.png (256×256) 与 icon.ico (多尺寸)。
字体用宋体（simsun.ttc）贴合活字气质；空格子用虚线描边表示"留白待排"。
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ICON_DIR = ROOT / "src-tauri" / "icons"
ICON_DIR.mkdir(parents=True, exist_ok=True)

S = 256
BG = (243, 238, 226)        # 宣纸底色
FRAME = (60, 52, 44)        # 字盘木框
CELL_BG = (250, 247, 238)   # 字格底
INK = (43, 38, 33)          # 活字墨色
EMPTY = (176, 166, 150)     # 空格虚线

FONT_PATH = Path("C:/Windows/Fonts/simsun.ttc")
FONT_SIZE = 92


def font():
    if FONT_PATH.exists():
        return ImageFont.truetype(str(FONT_PATH), FONT_SIZE)
    return ImageFont.load_default()


def draw_icon(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), BG + (255,))
    d = ImageDraw.Draw(img)
    k = size / S

    def box(x, y, w, h):
        return [int(x * k), int(y * k), int((x + w) * k), int((y + h) * k)]

    # 外框 + 内衬
    d.rounded_rectangle(box(10, 10, 236, 236), radius=int(16 * k), fill=FRAME)
    d.rounded_rectangle(box(20, 20, 216, 216), radius=int(10 * k), fill=CELL_BG)

    gap = 12
    cell = 104
    xs = [30, 30 + cell + gap]
    ys = [30, 30 + cell + gap]
    chars = [("文", 0, 0), ("图", 1, 0), ("表", 0, 1)]

    f = ImageFont.truetype(str(FONT_PATH), int(FONT_SIZE * k)) if FONT_PATH.exists() else ImageFont.load_default()

    for ch, cx, cy in chars:
        x, y = xs[cx], ys[cy]
        d.rounded_rectangle(box(x, y, cell, cell), radius=int(8 * k), fill=BG, outline=FRAME, width=max(1, int(2 * k)))
        bb = d.textbbox((0, 0), ch, font=f)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        px = (x + (cell - tw) / 2 - bb[0]) * k
        py = (y + (cell - th) / 2 - bb[1]) * k
        d.text((px, py), ch, font=f, fill=INK)

    # 右下空格：虚线描边
    x, y = xs[1], ys[1]
    x0, y0, x1, y1 = box(x, y, cell, cell)
    d.rounded_rectangle([x0, y0, x1, y1], radius=int(8 * k), fill=CELL_BG)
    seg = int(10 * k)
    for gx in range(x0, x1, seg * 2):
        d.line([(gx, y0), (min(gx + seg, x1), y0)], fill=EMPTY, width=max(1, int(2 * k)))
        d.line([(gx, y1), (min(gx + seg, x1), y1)], fill=EMPTY, width=max(1, int(2 * k)))
    for gy in range(y0, y1, seg * 2):
        d.line([(x0, gy), (x0, min(gy + seg, y1))], fill=EMPTY, width=max(1, int(2 * k)))
        d.line([(x1, gy), (x1, min(gy + seg, y1))], fill=EMPTY, width=max(1, int(2 * k)))

    return img


def main():
    master = draw_icon(256)
    png_path = ICON_DIR / "icon.png"
    master.save(png_path)
    ico_path = ICON_DIR / "icon.ico"
    master.save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print(f"生成: {png_path}")
    print(f"生成: {ico_path}")


if __name__ == "__main__":
    main()
