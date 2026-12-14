#!/usr/bin/env python3
"""Insert a classes.dex into an APK produced by aapt2 (zero external deps)."""
import sys, zipfile, shutil, os

def main(base_apk, dex_path, out_apk):
    if os.path.exists(out_apk):
        os.remove(out_apk)
    with zipfile.ZipFile(base_apk, "r") as zin, zipfile.ZipFile(out_apk, "w", zipfile.ZIP_DEFLATED) as zout:
        names = set()
        for item in zin.infolist():
            if item.filename == "classes.dex":
                continue
            zout.writestr(item, zin.read(item.filename))
            names.add(item.filename)
        if "classes.dex" not in names:
            with open(dex_path, "rb") as f:
                zout.writestr("classes.dex", f.read())
    print("wrote", out_apk)

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3])
