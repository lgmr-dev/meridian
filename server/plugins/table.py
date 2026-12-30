import re

from server.plugins.errors import PluginProtocolError

DECIMAL = re.compile(r"-?\d+(\.\d+)?", re.ASCII)
DATE = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
TIMESTAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z", re.ASCII)
COLUMN_TYPES = frozenset({"date", "timestamp", "decimal", "integer", "string", "boolean"})


def _fault(message: str) -> PluginProtocolError:
    return PluginProtocolError("invalid_table", message)


def _valid_cell(kind: str, value: object) -> bool:
    if kind == "decimal":
        return isinstance(value, str) and DECIMAL.fullmatch(value) is not None
    if kind == "date":
        return isinstance(value, str) and DATE.fullmatch(value) is not None
    if kind == "timestamp":
        return isinstance(value, str) and TIMESTAMP.fullmatch(value) is not None
    if kind == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if kind == "boolean":
        return isinstance(value, bool)
    return isinstance(value, str)


def decode_table(table: object) -> dict:
    if not isinstance(table, dict) or set(table) != {"columns", "rows"}:
        raise _fault("a table has exactly the keys columns and rows")
    columns, rows = table["columns"], table["rows"]
    if not isinstance(columns, list) or not columns or not isinstance(rows, list):
        raise _fault("columns must be a non-empty list and rows a list")
    names = set()
    for column in columns:
        if not isinstance(column, dict) or set(column) != {"name", "type", "unit", "nullable"}:
            raise _fault("a column has exactly the keys name, type, unit and nullable")
        if not isinstance(column["name"], str) or not column["name"] or column["name"] in names:
            raise _fault("column names must be unique non-empty strings")
        if not isinstance(column["type"], str) or column["type"] not in COLUMN_TYPES:
            raise _fault("unknown column type")
        if column["unit"] is not None and not isinstance(column["unit"], str):
            raise _fault("a column unit is a string or null")
        if not isinstance(column["nullable"], bool):
            raise _fault("nullable must be a boolean")
        names.add(column["name"])
    for row in rows:
        if not isinstance(row, list) or len(row) != len(columns):
            raise _fault("each row has one cell for each column")
        for column, value in zip(columns, row):
            if value is None:
                if not column["nullable"]:
                    raise _fault(f"null in the non-nullable column {column['name']}")
            elif not _valid_cell(column["type"], value):
                raise _fault(f"invalid {column['type']} cell in the column {column['name']}")
    return {"columns": columns, "rows": rows}
