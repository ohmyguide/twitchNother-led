"""Validate the S3 build and publish four sparse images, never a full flash dump."""
import hashlib
import json
from pathlib import Path
import struct
import zipfile

root = Path(__file__).resolve().parents[1]
src = root / 'source/Twitch_LED_S3'
out = root / 'out-s3'
dest = root / 'firmware/s3-1'
dest.mkdir(exist_ok=True, parents=True)
stem = 'Twitch_LED_S3.ino'
merged = (out / (stem + '.merged.bin')).read_bytes()
blobs = {
    'bootloader': (0, (out / (stem + '.bootloader.bin')).read_bytes()),
    'partitions': (0x8000, (out / (stem + '.partitions.bin')).read_bytes()),
    'boot_app0': (0xe000, merged[0xe000:0x10000]),
    'app': (0x10000, (out / (stem + '.bin')).read_bytes()),
}
assert len(merged) == 16 * 1024 * 1024
for key, (addr, data) in blobs.items():
    assert len(data) % 4 == 0 and merged[addr:addr+len(data)] == data, key
    if key in ['bootloader', 'app']:
        assert data[0] == 0xe9 and data[2:4] == b'\x02\x4f' and data[12:14] == b'\x09\x00', key
        assert data[23] == 1 and hashlib.sha256(data[:-32]).digest() == data[-32:], key
assert 0x1000 < len(blobs['bootloader'][1]) <= 0x8000
assert 0x10000 < len(blobs['app'][1]) <= 0x300000
assert b'TENERGY_S3 S3.1' in blobs['app'][1]
assert blobs['boot_app0'][1][:4] == b'\x01\x00\x00\x00'
assert merged[0x9000:0xe000] == b'\xff'*0x5000
expected = [
    ('nvs',1,2,0x9000,0x5000), ('otadata',1,0,0xe000,0x2000),
    ('app0',0,16,0x10000,0x300000), ('app1',0,17,0x310000,0x300000),
    ('spiffs',1,130,0x610000,0x9e0000), ('coredump',1,3,0xff0000,0x10000)
]
table = blobs['partitions'][1]
assert len(table) == 3072 and table[192:194] == b'\xeb\xeb'
assert hashlib.md5(table[:192]).digest() == table[208:224]
for i, row in enumerate(expected):
    magic, typ, subtype, off, size, name, flags = struct.unpack_from('<HBBII16sI', table, i*32)
    assert magic == 0x50aa and not flags and (name.rstrip(b'\0').decode(),typ,subtype,off,size) == row, row
release = dict(version='6.3-S3.1', chip='ESP32-S3', flash=16777216, psram=8388608,
               target='LILYGO T-Energy S3', hardware_tested=False, parts={})
for key, (addr, data) in blobs.items():
    file = key+'.bin'
    (dest / file).write_bytes(data)
    release['parts'][key] = dict(file=file, offset=addr, size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),md5=hashlib.md5(data).hexdigest())
with zipfile.ZipFile(dest / 'Twitch_LED_S3.zip','w',zipfile.ZIP_DEFLATED) as z:
    for name in (stem, 'VideoV63.h', 'partitions.csv'):
        path = src / name
        z.write(path, 'Twitch_LED_S3/'+name)
        release.setdefault('source_sha256',{})[name]=hashlib.sha256(path.read_bytes()).hexdigest()
(dest / 'release.json').write_text(json.dumps(release,indent=2)+'\n',encoding='utf-8')
print(dest, 'S3 headers, embedded SHA-256, partition offsets, OTA and source archive OK')
