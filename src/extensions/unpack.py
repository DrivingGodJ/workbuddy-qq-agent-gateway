"""Extract small extension archives in a new, private staging directory."""
import pathlib
import shutil
import stat
import sys
import zipfile

root = pathlib.Path(sys.argv[2])
root.mkdir(mode=0o700)
with zipfile.ZipFile(sys.argv[1]) as archive:
    entries = archive.infolist()
    if len(entries) > 3000 or sum(e.file_size for e in entries) > 64 * 1024 * 1024:
        raise ValueError("archive too large")
    for entry in entries:
        path = pathlib.PurePosixPath(entry.filename)
        if (path.is_absolute() or ".." in path.parts or "\\" in entry.filename or ":" in entry.filename
                or stat.S_ISLNK(entry.external_attr >> 16) or any(p.endswith((" ", ".")) for p in path.parts)):
            raise ValueError("unsafe path")
        if entry.is_dir():
            continue
        dest = root.joinpath(*path.parts)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(entry) as source, dest.open("xb") as output:
            shutil.copyfileobj(source, output)
        if entry.external_attr >> 16 & 0o111:
            dest.chmod(0o700)
