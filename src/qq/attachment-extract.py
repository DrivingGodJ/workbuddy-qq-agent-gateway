"""Extract received text/XLSX/DOCX without macros, external links or dependencies.

Adapted from PR #1 (alexjiang233) for WorkBuddy QQ Agent Gateway.
"""
import io
import json
import posixpath
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import PurePosixPath

LIMIT = 200_000
MAX_RAW_BYTES = 10 * 1024 * 1024
MAX_XML = 16 * 1024 * 1024
MAX_ZIP_ENTRIES = 5000
MAX_ZIP_EXPANDED = 64 * 1024 * 1024

TEXT_EXTENSIONS = (".txt", ".md", ".csv", ".tsv", ".json", ".log", ".yaml", ".yml")


def _read_xml(archive: zipfile.ZipFile, name: str) -> ET.Element:
    info = archive.getinfo(name)
    if info.file_size > MAX_XML:
        raise ValueError("Document XML exceeds extraction limit")
    with archive.open(info) as member:
        data = member.read(MAX_XML + 1)
    if len(data) > MAX_XML:
        raise ValueError("Document XML exceeds extraction limit")
    lower = data.lower()
    if b"<!doctype" in lower or b"<!entity" in lower:
        raise ValueError("Document entities are not supported")
    return ET.fromstring(data)


def extract(data: bytes, extension: str) -> dict:
    ext = (extension or "").lower()
    if ext in TEXT_EXTENSIONS:
        encodings = (
            "utf-8-sig",
            "utf-16" if data[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8",
            "gb18030",
        )
        for encoding in encodings:
            try:
                text = data.decode(encoding)
                return {
                    "format": ext[1:],
                    "text": text[:LIMIT],
                    "truncated": len(text) > LIMIT,
                }
            except UnicodeError:
                pass
        raise ValueError("Unsupported text encoding")

    if ext not in (".xlsx", ".docx"):
        raise ValueError(
            "Supported received attachments: TXT, MD, CSV, TSV, JSON, LOG, YAML, XLSX and DOCX; "
            "other formats need a separate reader"
        )

    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        if len(infos) > MAX_ZIP_ENTRIES or sum(max(0, i.file_size) for i in infos) > MAX_ZIP_EXPANDED:
            raise ValueError("Expanded document exceeds extraction limit")

        if ext == ".docx":
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            root = _read_xml(archive, "word/document.xml")
            text = "\n".join("".join(p.itertext()) for p in root.findall(".//w:p", ns))
            return {"format": "docx", "text": text[:LIMIT], "truncated": len(text) > LIMIT}

        ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        names_in_zip = set(archive.namelist())
        strings = []
        if "xl/sharedStrings.xml" in names_in_zip:
            strings = [
                "".join(node.itertext())
                for node in _read_xml(archive, "xl/sharedStrings.xml").findall("s:si", ns)
            ]

        sheet_names = {}
        if "xl/workbook.xml" in names_in_zip and "xl/_rels/workbook.xml.rels" in names_in_zip:
            relations = {
                r.get("Id"): r.get("Target")
                for r in _read_xml(archive, "xl/_rels/workbook.xml.rels")
            }
            rel_attr = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
            for sheet in _read_xml(archive, "xl/workbook.xml").findall("s:sheets/s:sheet", ns):
                target = relations.get(sheet.get(rel_attr), "") or ""
                if not target:
                    continue
                path = target.lstrip("/") if target.startswith("/") else posixpath.normpath("xl/" + target)
                sheet_names[path] = sheet.get("name", "sheet")

        sheets = [
            i.filename
            for i in infos
            if i.filename.startswith("xl/worksheets/")
            and i.filename.endswith(".xml")
            and "/_rels/" not in i.filename
        ]
        lines = []
        chars = 0
        truncated = len(sheets) > 10
        for path in sheets[:10]:
            title = f"[Sheet: {sheet_names.get(path, PurePosixPath(path).stem)}]"
            lines.append(title)
            chars += len(title) + 1
            rows = _read_xml(archive, path).findall("s:sheetData/s:row", ns)
            if len(rows) > 1000:
                truncated = True
            for row in rows[:1000]:
                cells = []
                for cell in list(row)[:256]:
                    value = cell.findtext("s:v", default="", namespaces=ns)
                    cell_type = cell.get("t")
                    if cell_type == "s":
                        try:
                            value = strings[int(value)]
                        except (ValueError, IndexError):
                            value = "[invalid shared string]"
                    elif cell_type == "inlineStr":
                        inline = cell.find("s:is", ns)
                        value = "".join(inline.itertext()) if inline is not None else ""
                    cells.append(f"{cell.get('r', '')}={value}")
                line = " | ".join(cells)
                if chars + len(line) > LIMIT:
                    truncated = True
                    break
                lines.append(line)
                chars += len(line) + 1
            if chars >= LIMIT - 1000:
                break
        return {
            "format": "xlsx",
            "text": "\n".join(lines)[:LIMIT],
            "truncated": truncated,
            "note": "Cell values are cached values; formulas are not executed. Numeric Excel dates are not converted.",
        }


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(MAX_RAW_BYTES + 1)
        if len(raw) > MAX_RAW_BYTES:
            raise ValueError("Attachment exceeds 10 MiB extraction limit")
        ext_arg = sys.argv[1].lower() if len(sys.argv) > 1 else ""
        result = extract(raw, ext_arg)
    except Exception as exc:
        result = {"error": str(exc)}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
