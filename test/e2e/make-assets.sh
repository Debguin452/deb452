#!/bin/sh
set -e
cd "$(dirname "$0")"
mkdir -p assets/shots
python3 - <<'PY'
from PIL import Image, ImageDraw
import random
random.seed(4)
for i, (w, h, c) in enumerate([(1600, 1200, (222, 180, 82)), (1200, 1600, (90, 110, 160)), (1400, 1400, (150, 80, 100))]):
    im = Image.new('RGB', (w, h), c)
    d = ImageDraw.Draw(im)
    for _ in range(60):
        x, y, r = random.randint(0, w), random.randint(0, h), random.randint(30, 160)
        d.ellipse((x, y, x + r, y + r), fill=tuple(random.randint(20, 255) for _ in range(3)))
    im.save(f'assets/photo{i}.jpg', 'JPEG', quality=88)
PY
for n in 1 2; do
  ffmpeg -loglevel error -y -f lavfi -i "testsrc=duration=3:size=480x480:rate=24" -f lavfi -i "sine=frequency=$((300+n*140)):duration=3" -c:v libvpx -b:v 400k -c:a libvorbis -shortest assets/video$n.webm
done
