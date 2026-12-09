"""Make images/icon-256.png from icon.png: trim to the alpha bounding box, centre on a
transparent square with a 6 % margin, resize to 256x256. Run by hand (needs Pillow)."""
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parent.parent
img = Image.open(root / "icon.png").convert("RGBA")
bbox = img.getchannel("A").getbbox()
if bbox:
    img = img.crop(bbox)
side = round(max(img.size) / (1 - 2 * 0.06))
canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2), img)
out = root / "images" / "icon-256.png"
out.parent.mkdir(exist_ok=True)
canvas.resize((256, 256), Image.LANCZOS).save(out)
print(out)
