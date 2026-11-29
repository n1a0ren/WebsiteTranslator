# 產生擴充功能圖示：藍底圓角方塊 + 白色「译」字。
# 只用來生一次檔案，圖示本身會 commit 進 repo，日常不需要跑。
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'icons')
os.makedirs(OUT, exist_ok=True)

BLUE = (43, 125, 233, 255)

FONTS = [
    r'C:\Windows\Fonts\msyhbd.ttc',
    r'C:\Windows\Fonts\msyh.ttc',
    r'C:\Windows\Fonts\simhei.ttf',
]


def load_font(size):
    for path in FONTS:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def make(size):
    # 先畫 4 倍大再縮小，邊緣才不會有鋸齒
    s = size * 4
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=BLUE)

    font = load_font(int(s * 0.62))
    ch = '译'
    box = d.textbbox((0, 0), ch, font=font)
    w = box[2] - box[0]
    h = box[3] - box[1]
    d.text(((s - w) / 2 - box[0], (s - h) / 2 - box[1]), ch, font=font, fill=(255, 255, 255, 255))

    return img.resize((size, size), Image.LANCZOS)


for px in (16, 32, 48, 128):
    p = os.path.join(OUT, f'{px}.png')
    make(px).save(p, 'PNG')
    print('wrote', p)
