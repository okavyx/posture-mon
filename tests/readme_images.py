"""Check that both README illustrations are linked and intact."""
from pathlib import Path
import re
import struct
import sys
import zlib

root = Path(__file__).resolve().parents[1]
links = re.findall(r'!\[[^\]]+\]\((docs/images/[^)]+)\)', (root / 'README.md').read_text())
files = {p.relative_to(root).as_posix() for p in (root / 'docs/images').glob('*.png')}
if len(files) != 2 or set(links) != files or 'docs/images/banner.png' not in files:
    sys.exit('Missing README illustration or link')
for name in files:
    with (root / name).open('rb') as image:
        if image.read(8) != b'\x89PNG\r\n\x1a\n':
            sys.exit(f'Invalid PNG signature in {name}')
        while True:
            header = image.read(8)
            if len(header) != 8:
                sys.exit(f'Truncated PNG in {name}')
            size, kind = struct.unpack('>I4s', header)
            chunk = image.read(size)
            if len(chunk) != size or image.read(4) != struct.pack('>I', zlib.crc32(kind + chunk)):
                sys.exit(f'Damaged PNG in {name}')
            if kind == b'IEND':
                break
print('Both README images passed')
