#!/usr/bin/env python3
import json
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET


NS = {"a": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}

STAGE_MAP = {
    "执行阶段": "EXECUTION",
    "编译阶段": "PHYSICAL_PLAN",
}

RULE_OVERRIDES = {
    "Bucket size is too large(>2G) after compress": {
        "name": "XLSX-01 Bucket size too large after compress",
        "exceptionType": "RESOURCE_LIMIT",
        "severity": "HIGH",
        "patterns": [
            r"(?i)Bucket\s+size\s+is\s+too\s+large\s*\(>\s*2G\)\s+after\s+compress",
            r"(?i)bucket\s+size.*too\s+large.*after\s+compress",
        ],
        "title": "Bucket 压缩后超过 2G 限制",
    },
    "Operation Exception: org.apache.hive.service.cli.HiveSQLException: EXECUTION FAILED: Task MAPRED-SPARK error SparkException: [Error 1] Topo check failed. Mapred tasks exceed 1000000000": {
        "name": "XLSX-02 Topo check failed due to excessive mapred tasks",
        "exceptionType": "RESOURCE_LIMIT",
        "severity": "HIGH",
        "patterns": [
            r"(?i)Topo\s+check\s+failed",
            r"(?i)Mapred\s+tasks\s+exceed\s+\d+",
        ],
        "title": "Map/Reduce 任务乘积超过系统限制",
    },
    "file number exceed watermark, max:50000, current:50008": {
        "name": "XLSX-03 File number exceeds watermark",
        "exceptionType": "RESOURCE_LIMIT",
        "severity": "HIGH",
        "patterns": [
            r"(?i)file\s+number\s+exceed\s+watermark,\s*max:\s*\d+,\s*current:\s*\d+",
        ],
        "title": "小文件数量超过阈值",
    },
    "De-Compress data failed.......because net.jpountz.lz4.LZ4Exception: Error decoding offset 193534 of input buffer": {
        "name": "XLSX-04 LZ4 decompress data failed",
        "exceptionType": "IO_ERROR",
        "severity": "HIGH",
        "patterns": [
            r"(?i)De-Compress\s+data\s+failed.*LZ4Exception:\s+Error\s+decoding\s+offset\s+\d+\s+of\s+input\s+buffer",
            r"(?i)LZ4Exception:\s+Error\s+decoding\s+offset\s+\d+",
        ],
        "title": "LZ4 解压失败，疑似数据文件损坏",
    },
    "java.lang.Exception: Out of Memory Error: Out of memory, cannot allocate 262136l(large memory). Current: 34359896656l, Large Memory: 34359634520l": {
        "name": "XLSX-05 Out of memory cannot allocate large memory",
        "exceptionType": "MEMORY_EXCEEDED",
        "severity": "HIGH",
        "patterns": [
            r"(?i)Out\s+of\s+Memory\s+Error:\s+Out\s+of\s+memory,\s+cannot\s+allocate\s+\d+l\s*\(large\s+memory\)",
            r"(?i)cannot\s+allocate\s+\d+l\s*\(large\s+memory\)",
        ],
        "title": "Executor 大内存分配失败",
    },
    "ava.lang.RuntimeException: Column 11 has value more than 65536": {
        "name": "XLSX-06 Column value exceeds string length limit",
        "exceptionType": "TYPE_ERROR",
        "severity": "HIGH",
        "patterns": [
            r"(?i)[Jj]?ava\.lang\.RuntimeException:\s+Column\s+\d+\s+has\s+value\s+more\s+than\s+\d+",
            r"(?i)Column\s+\d+\s+has\s+value\s+more\s+than\s+\d+",
        ],
        "title": "字段值超过字符串长度限制",
    },
    "holodesk don't support optimizeRowkeyScanner when filter contains blob columns": {
        "name": "XLSX-07 Blob columns are not supported by optimizeRowkeyScanner",
        "exceptionType": "TYPE_ERROR",
        "severity": "MEDIUM",
        "patterns": [
            r"(?i)holodesk\s+don'?t\s+support\s+optimizeRowkeyScanner\s+when\s+filter\s+contains\s+blob\s+columns",
        ],
        "title": "RowKey 扫描优化不支持 blob 过滤",
    },
    "Not support complex calculations to blob/clob table": {
        "name": "XLSX-08 Complex calculations are not supported on blob/clob table",
        "exceptionType": "TYPE_ERROR",
        "severity": "MEDIUM",
        "patterns": [
            r"(?i)Not\s+support\s+complex\s+calculations\s+to\s+blob/clob\s+table",
        ],
        "title": "blob/clob 表不支持复杂计算",
    },
    "delta number in rowset over limit, rowset:1152922137199915008, max:50, current:83, section over limitation": {
        "name": "XLSX-09 Delta number in rowset exceeds limit",
        "exceptionType": "RESOURCE_LIMIT",
        "severity": "HIGH",
        "patterns": [
            r"(?i)delta\s+number\s+in\s+rowset\s+over\s+limit,\s*rowset:\s*\d+,\s*max:\s*\d+,\s*current:\s*\d+,\s*section\s+over\s+limitation",
        ],
        "title": "rowset 的 delta 文件数量超限",
    },
    "Executor rowsetReader read failed, due to row set id : 1152921804079243264 not found": {
        "name": "XLSX-10 Rowset reader failed because row set id was not found",
        "exceptionType": "DATA_ACCESS_ERROR",
        "severity": "HIGH",
        "patterns": [
            r"(?i)Executor\s+rowsetReader\s+read\s+failed,\s+due\s+to\s+row\s+set\s+id\s*:\s*\d+\s+not\s+found",
            r"(?i)row\s+set\s+id\s*:\s*\d+\s+not\s+found",
        ],
        "title": "rowset 文件切换过程中读取旧文件失败",
    },
    "Java.lang.RuntimeException: Not found blob key: [0, 49, 48, 48, 48, 48, 48, 54, 54, 124, 124, 49, 50, 0, -128, 0, 0, 12, 1]": {
        "name": "XLSX-11 Blob key was not found",
        "exceptionType": "DATA_ACCESS_ERROR",
        "severity": "HIGH",
        "patterns": [
            r"(?i)[Jj]ava\.lang\.RuntimeException:\s+Not\s+found\s+blob\s+key:\s+\[.*\]",
            r"(?i)Not\s+found\s+blob\s+key",
        ],
        "title": "blob key 缺失，疑似数据文件异常",
    },
    "nf shuffle read fetch data failed": {
        "name": "XLSX-12 NF shuffle read fetch data failed",
        "exceptionType": "TASK_TIMEOUT",
        "severity": "HIGH",
        "patterns": [
            r"(?i)nf\s+shuffle\s+read\s+fetch\s+data\s+failed",
        ],
        "title": "NF shuffle 拉取数据失败",
    },
    "huge bucket size 2156409174，exceed limit 2147483648": {
        "name": "XLSX-13 Huge bucket size exceeds limit",
        "exceptionType": "RESOURCE_LIMIT",
        "severity": "HIGH",
        "patterns": [
            r"(?i)huge\s+bucket\s+size\s+\d+[，,]\s*exceed\s+limit\s+\d+",
            r"(?i)huge\s+bucket\s+size.*exceed\s+limit",
        ],
        "title": "单桶文件过大超出限制",
    },
    "Holodesk performance RowKey table contains rowset with unknown compact level: 0": {
        "name": "XLSX-14 RowKey table contains rowset with unknown compact level",
        "exceptionType": "DATA_ACCESS_ERROR",
        "severity": "HIGH",
        "patterns": [
            r"(?i)Holodesk\s+performance\s+RowKey\s+table\s+contains\s+rowset\s+with\s+unknown\s+compact\s+level:\s*\d+",
            r"(?i)unknown\s+compact\s+level:\s*\d+",
        ],
        "title": "rowset compact level 异常",
    },
    "Requested array size exceeds VM limit": {
        "name": "XLSX-15 Requested array size exceeds VM limit",
        "exceptionType": "MEMORY_EXCEEDED",
        "severity": "HIGH",
        "patterns": [
            r"(?i)Requested\s+array\s+size\s+exceeds\s+VM\s+limit",
        ],
        "title": "结果序列化时触发 JVM 数组大小限制",
    },
}


def load_shared_strings(archive: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in archive.namelist():
        return []

    root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
    strings: list[str] = []
    for item in root.findall("a:si", NS):
        texts = [node.text or "" for node in item.iterfind(".//a:t", NS)]
        strings.append("".join(texts))
    return strings


def read_sheet_rows(path: Path) -> list[list[str]]:
    with zipfile.ZipFile(path) as archive:
        shared_strings = load_shared_strings(archive)
        sheet = ET.fromstring(archive.read("xl/worksheets/sheet1.xml"))
        sheet_data = sheet.find("a:sheetData", NS)
        if sheet_data is None:
            return []

        rows: list[list[str]] = []
        for row in sheet_data.findall("a:row", NS):
            values: list[str] = []
            for cell in row.findall("a:c", NS):
                cell_type = cell.attrib.get("t")
                value = cell.find("a:v", NS)
                if value is None:
                    values.append("")
                elif cell_type == "s":
                    values.append(shared_strings[int(value.text or "0")])
                else:
                    values.append(value.text or "")
            rows.append(values)
        return rows


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def build_pattern(message: str) -> str:
    escaped = re.escape(normalize_text(message))
    escaped = re.sub(r"(\\\d)+", r"\\d+", escaped)
    escaped = re.sub(r"\\\s+", r"\\s+", escaped)
    escaped = escaped.replace(r"\.\.\.\.\.\.\.", r".*")
    escaped = re.sub(r"(\\d\+)(?:,\\d\+)+", r"\\d+(?:,\\d+)*", escaped)
    return f"(?i){escaped}"


def detect_exception_type(stage: str, text: str) -> str:
    lower = text.lower()

    if "out of memory" in lower or "vm limit" in lower or "cannot allocate" in lower:
        return "MEMORY_EXCEEDED"
    if "timeout" in lower:
        return "TASK_TIMEOUT"
    if "too large" in lower or "over limit" in lower or "exceed limit" in lower or "watermark" in lower:
        return "RESOURCE_LIMIT"
    if "de-compress" in lower or "decoding offset" in lower or "blob key" in lower:
        return "IO_ERROR"
    if "not found" in lower or "read failed" in lower:
        return "DATA_ACCESS_ERROR"
    if stage == "PHYSICAL_PLAN":
        return "PHYSICAL_PLAN_ERROR"
    return "EXECUTION_ERROR"


def detect_severity(exception_type: str, text: str) -> str:
    lower = text.lower()
    if exception_type in {"MEMORY_EXCEEDED", "IO_ERROR", "DATA_ACCESS_ERROR", "TASK_TIMEOUT"}:
        return "HIGH"
    if exception_type == "RESOURCE_LIMIT":
        return "HIGH"
    if "don't support" in lower or "not support" in lower:
        return "MEDIUM"
    return "HIGH"


def convert_row(index: int, row: list[str]) -> dict[str, object]:
    message = normalize_text(row[0] if len(row) > 0 else "")
    stage_cn = normalize_text(row[1] if len(row) > 1 else "")
    cause = normalize_text(row[2] if len(row) > 2 else "")
    suggestion_raw = (row[3] if len(row) > 3 else "").strip()

    stage = STAGE_MAP.get(stage_cn, "UNKNOWN")
    merged_text = " ".join(part for part in [message, cause, suggestion_raw] if part)
    exception_type = detect_exception_type(stage, merged_text)
    severity = detect_severity(exception_type, merged_text)
    override = RULE_OVERRIDES.get(message)

    if override:
        exception_type = override["exceptionType"]
        severity = override["severity"]

    suggestion_parts = []
    if cause:
        suggestion_parts.append(f"故障原因：{cause}")
    if suggestion_raw:
        suggestion_parts.append(f"建议：{suggestion_raw}")
    if not suggestion_parts:
        suggestion_parts.append("建议：请结合原始报错和上下游日志进一步排查。")

    name_seed = cause or message or f"规则 {index:02d}"
    name = f"XLSX-{index:02d} {name_seed[:60]}"
    title = cause or message
    patterns = [build_pattern(message)]

    if override:
        name = override["name"]
        title = override["title"]
        patterns = override["patterns"]

    return {
        "name": name,
        "exceptionType": exception_type,
        "sqlStage": stage,
        "severity": severity,
        "patterns": patterns,
        "title": title,
        "suggestion": "\n".join(suggestion_parts),
        "enabled": True,
        "priority": 80,
    }


def main() -> int:
    if len(sys.argv) != 3:
        print("Usage: convert_rules_xlsx.py <input.xlsx> <output.json>", file=sys.stderr)
        return 1

    input_path = Path(sys.argv[1])
    output_path = Path(sys.argv[2])

    rows = read_sheet_rows(input_path)
    if len(rows) <= 1:
        print("No data rows found in workbook", file=sys.stderr)
        return 1

    rules = [convert_row(index, row) for index, row in enumerate(rows[1:], start=1)]
    payload = {
        "source": str(input_path),
        "generatedBy": "tools/convert_rules_xlsx.py",
        "rules": rules,
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Generated {len(rules)} rules -> {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
