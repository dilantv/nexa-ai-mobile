#!/usr/bin/env python3
"""zipalign replacement (4-byte alignment) - zero external deps.

Android requires STORED (uncompressed) entries - notably resources.arsc - to
start on a 4-byte boundary for apps targeting API 30+. This rewrites an APK
with correct alignment. Alignment is achieved by padding each stored entry's
local-header extra field, which archive readers skip by length.
"""
import sys, zipfile


def zipalign(src, dst, alignment=4):
    with zipfile.ZipFile(src, "r") as zin:
        infos = zin.infolist()
        raw = {i.filename: zin.read(i.filename) for i in infos}

    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        f = zout.fp  # underlying file object, used to compute exact offsets
        for info in infos:
            name = info.filename
            data = raw[name]
            is_dir = name.endswith("/")
            # resources.arsc and any *.so must stay uncompressed for alignment
            force_stored = name == "resources.arsc" or name.endswith(".so")

            zi = zipfile.ZipInfo(name, date_time=info.date_time)
            zi.external_attr = info.external_attr
            zi.internal_attr = info.internal_attr
            zi.create_system = info.create_system

            if is_dir:
                zi.compress_type = zipfile.ZIP_STORED
                zout.writestr(zi, b"")
                continue

            if force_stored:
                zi.compress_type = zipfile.ZIP_STORED
                # compute padding so the stored data begins 4-byte aligned
                off = f.tell()
                name_len = len(name.encode("utf-8"))
                base = off + 30 + name_len
                rem = (-base) % alignment
                pad = rem
                if pad and pad < 4:
                    pad += alignment  # keep a valid (>=4 byte) extra field
                zi.extra = b"\x00" * pad
                zout.writestr(zi, data)
            else:
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.extra = info.extra or b""
                zout.writestr(zi, data)
    print("aligned ->", dst)


if __name__ == "__main__":
    zipalign(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 4)
