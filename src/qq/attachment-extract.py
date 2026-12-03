"""Extract received text/XLSX/DOCX without macros, external links or dependencies."""
import json
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import PurePosixPath

LIMIT = 200000
MAX_XML = 16 * 1024 * 1024


def xml(archive, name):
    info = archive.getinfo(name)
    if info.file_size > MAX_XML:
        raise ValueError("Document XML exceeds extraction limit")
    data = archive.read(name)
    if b"<!DOCTYPE" in data or b"<!ENTITY" in data:
        raise ValueError("Document entities are not supported")
    return ET.fromstring(data)


def extract(data, extension):
    if extension in (".txt", ".md", ".csv", ".tsv", ".json", ".log", ".yaml", ".yml"):
        for encoding in ("utf-8-sig", "utf-16" if data[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8", "gb18030"):
            try:
                text = data.decode(encoding)
                return {"format": extension[1:], "text": text[:LIMIT], "truncated": len(text) > LIMIT}
            except UnicodeError:
                pass
        raise ValueError("Unsupported text encoding")
    if extension not in (".xlsx", ".docx"):
        raise ValueError("Supported received attachments: TXT, MD, CSV, TSV, JSON, LOG, YAML, XLSX and DOCX; other formats need a separate reader")
    import io
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        if len(infos) > 5000 or sum(i.file_size for i in infos) > 64 * 1024 * 1024:
            raise ValueError("Expanded document exceeds extraction limit")
        if extension == ".docx":
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            root = xml(archive, "word/document.xml")
            text = "\n".join("".join(p.itertext()) for p in root.findall(".//w:p", ns))
            return {"format": "docx", "text": text[:LIMIT], "truncated": len(text) > LIMIT}
        ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = ["".join(node.itertext()) for node in xml(archive, "xl/sharedStrings.xml").findall("s:si", ns)]
        names = {}
        if "xl/workbook.xml" in archive.namelist() and "xl/_rels/workbook.xml.rels" in archive.namelist():
            relations = {r.get("Id"): r.get("Target") for r in xml(archive, "xl/_rels/workbook.xml.rels")}
            for sheet in xml(archive, "xl/workbook.xml").findall("s:sheets/s:sheet", ns):
                target = relations.get(sheet.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"), "")
                path = target.lstrip("/") if target.startswith("/") else "xl/" + target
                names[path] = sheet.get("name", "sheet")
        sheets = [i.filename for i in infos if i.filename.startswith("xl/worksheets/") and i.filename.endswith(".xml") and "/_rels/" not in i.filename]
        lines = []; chars = 0; truncated = len(sheets) > 10
        for path in sheets[:10]:
            title = f"[Sheet: {names.get(path, PurePosixPath(path).stem)}]"
            lines.append(title); chars += len(title)
            rows = xml(archive, path).findall("s:sheetData/s:row", ns)
            if len(rows) > 1000: truncated = True
            for row in rows[:1000]:
                cells = []
                for cell in list(row)[:256]:
                    value = cell.findtext("s:v", default="", namespaces=ns)
                    if cell.get("t") == "s":
                        try: value = strings[int(value)]
                        except (ValueError, IndexError): value = "[invalid shared string]"
                    elif cell.get("t") == "inlineStr":
                        inline = cell.find("s:is", ns); value = "".join(inline.itertext()) if inline is not None else ""
                    cells.append(f"{cell.get('r', '')}={value}")
                line = " | ".join(cells)
                if chars + len(line) > LIMIT: truncated = True; break
                lines.append(line); chars += len(line) + 1
            if chars >= LIMIT - 1000: break
        return {"format": "xlsx", "text": "\n".join(lines)[:LIMIT], "truncated": truncated,
                "note": "Cell values are cached values; formulas are not executed. Numeric Excel dates are not converted."}


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(10 * 1024 * 1024 + 1)
        if len(raw) > 10 * 1024 * 1024: raise ValueError("Attachment exceeds 10 MiB extraction limit")
        result = extract(raw, sys.argv[1].lower())
    except Exception as exc:
        result = {"error": str(exc)}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
