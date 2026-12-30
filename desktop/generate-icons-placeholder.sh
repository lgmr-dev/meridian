#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p src-tauri/icons

if [ -f src-tauri/icons/icon.png ]; then
    echo "Using src-tauri/icons/icon.png"
else
    echo "Generating placeholder circle icons..."
    .venv/bin/python3 -c "
import struct, zlib

def create_png(size, r, g, b):
    width = height = size
    raw = []
    for y in range(height):
        raw.append(0)
        for x in range(width):
            cx, cy = width/2, height/2
            radius = min(width, height) * 0.45
            dx, dy = x - cx, y - cy
            dist = (dx*dx + dy*dy) ** 0.5
            if dist < radius:
                factor = 1 - dist / radius * 0.3
                raw.extend([int(r*factor), int(g*factor), int(b*factor), 255])
            else:
                raw.extend([0, 0, 0, 0])
    def chunk(ct, data):
        c = ct + data
        return struct.pack('>I', len(data)) + c + struct.pack('>I', zlib.crc32(c) & 0xffffffff)
    ihdr = chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
    idat = chunk(b'IDAT', zlib.compress(bytes(raw)))
    return b'\x89PNG\r\n\x1a\n' + ihdr + idat + chunk(b'IEND', b'')

r, g, b = 0x31, 0x74, 0x8f
for size, name in [(32,'32x32.png'),(128,'128x128.png'),(256,'128x128@2x.png'),(512,'icon.png')]:
    with open(f'src-tauri/icons/{name}', 'wb') as f:
        f.write(create_png(size, r, g, b))
    print(f'  {name} ({size}x{size})')
"
fi

if command -v iconutil &>/dev/null && command -v sips &>/dev/null; then
    TMPDIR_ICONS=$(mktemp -d) || { echo "ERROR: Failed to create temp dir" >&2; exit 1; }
    ICONSET="$TMPDIR_ICONS/meridian.iconset"
    mkdir -p "$ICONSET"
    for size in 16 32 128 256 512; do
        sips -z $size $size src-tauri/icons/icon.png --out "$ICONSET/icon_${size}x${size}.png" >/dev/null 2>&1 || true
        double=$((size * 2))
        if [ $double -le 1024 ]; then
            sips -z $double $double src-tauri/icons/icon.png --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null 2>&1 || true
        fi
    done
    iconutil -c icns "$ICONSET" -o src-tauri/icons/icon.icns 2>/dev/null || true
    [ -n "$TMPDIR_ICONS" ] && rm -rf "$TMPDIR_ICONS"
    if [ -f src-tauri/icons/icon.icns ]; then
        echo "  icon.icns"
    fi
fi

echo "==> Icons generated in src-tauri/icons/"
