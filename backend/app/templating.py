import re
from typing import Any

_PATTERN = re.compile(r"\{([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+|\[\d+\])*)\}")
_TOKEN = re.compile(r"\.?([a-zA-Z0-9_]+)|\[(\d+)\]")


def resolve(namespace: dict[str, Any], path: str) -> Any:
    current: Any = namespace
    for name, index in _TOKEN.findall(path):
        if current is None:
            return None
        if index:
            i = int(index)
            current = current[i] if isinstance(current, list) and i < len(current) else None
        elif isinstance(current, dict):
            current = current.get(name)
        else:
            current = getattr(current, name, None)
    return current


def render(template: str, namespace: dict[str, Any]) -> str:
    def _sub(match: re.Match) -> str:
        value = resolve(namespace, match.group(1))
        return "" if value is None else str(value)

    return _PATTERN.sub(_sub, template)


def render_value(value: Any, namespace: dict[str, Any]) -> Any:
    if isinstance(value, str):
        whole = _PATTERN.fullmatch(value)
        if whole:
            resolved = resolve(namespace, whole.group(1))
            return resolved
        return render(value, namespace)
    if isinstance(value, list):
        return [render_value(v, namespace) for v in value]
    if isinstance(value, dict):
        return {k: render_value(v, namespace) for k, v in value.items()}
    return value


def condition_holds(condition: dict[str, Any] | None, namespace: dict[str, Any]) -> bool:
    if not condition:
        return True
    value = resolve(namespace, condition["path"])
    if "equals" in condition:
        return value == condition["equals"]
    if "not_equals" in condition:
        return value != condition["not_equals"]
    if "in" in condition:
        return value in condition["in"]
    return bool(value)
