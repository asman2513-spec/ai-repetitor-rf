"""Only a flattened, bounded JPEG leaves the server."""
from io import BytesIO
import resource
import sys
import warnings
from PIL import Image, ImageOps

resource.setrlimit(resource.RLIMIT_AS, (256 << 20, 256 << 20))
resource.setrlimit(resource.RLIMIT_CPU, (4, 4))
Image.MAX_IMAGE_PIXELS = 12000000
warnings.simplefilter("error", Image.DecompressionBombWarning)
raw = sys.stdin.buffer.read(4125001)
if len(raw) > 4125000:
    raise ValueError()
with Image.open(BytesIO(raw), formats=["PNG", "WEBP", "JPEG"]) as image:
    if image.format.lower() != sys.argv[1] or max(image.size) > 6000 or getattr(image, "n_frames", 1) != 1:
        raise ValueError()
    image.thumbnail((1800, 1800))
    clean = ImageOps.exif_transpose(image).convert("RGB")
    clean.info.clear()
    clean.save(sys.stdout.buffer, "JPEG", quality=86)
