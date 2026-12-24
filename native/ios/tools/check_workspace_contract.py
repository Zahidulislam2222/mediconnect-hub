"""Host gate for the role workspace contract and copy (native/shared/mobile-workspace*.json).

Mirrors the main structural rules of WorkspaceContract.swift (services, paths, methods, templates, item fields,
summary copy, search limits) so most bad contracts fail before any macOS minutes are used. It is not a full copy:
the Swift initializer and its unit tests stay the authority. It also checks that every authenticated web route in
src/App.tsx is named by a workspace section. Tests: native/ios/tools/test_check_workspace_contract.py.
"""
from pathlib import Path
import json
import re
import sys

NATIVE = Path(__file__).resolve().parents[2]
HUB = NATIVE.parent
SAFE_PATH = re.compile(r"/[A-Za-z0-9/_.-]+")
SAFE_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
SAFE_VALUE = re.compile(r"[A-Za-z0-9_.-]{1,64}")
KINDS = {"appointments", "messages", "settings", "assistant", "knowledge", "website", "list", "summary", "search"}
PUBLIC = {"/auth", "/admin-auth", "/knowledge", "/knowledge/:slug", "/privacy-policy", "/terms-of-service", "/hipaa-compliance"}


def safe_path(value):
    return bool(SAFE_PATH.fullmatch(value)) and "//" not in value and not value.endswith("/") and ".." not in value.split("/")


def safe_name(value):
    return isinstance(value, str) and bool(SAFE_NAME.fullmatch(value))


def safe_field(value):
    return all(SAFE_NAME.fullmatch(part) for part in value.split("."))


def check(contract, copy, services, web_routes):
    errors = []
    placeholder = contract["subjectPlaceholder"]
    assert re.fullmatch(r"\{[a-z]+\}", placeholder)
    assert 1 <= contract["maxItems"] <= 1000
    sections = {section["id"]: section for section in contract["sections"]}
    if len(sections) != len(contract["sections"]):
        errors.append("duplicate section id")
    if set(contract["roles"]) != {"patient", "doctor", "staff", "admin"}:
        errors.append("roles must be exactly patient, doctor, staff, admin")
    for role, ids in contract["roles"].items():
        if len(set(ids)) != len(ids) or any(i not in sections for i in ids):
            errors.append(f"role {role} lists an unknown or repeated section")
    privacy = contract["privacy"]
    if privacy["service"] not in services or not safe_path(privacy["exportPath"]) or not safe_path(privacy["erasurePath"]):
        errors.append("privacy contract")
    messages = contract["messages"]
    if messages["service"] not in services or not all(safe_path(messages[k]) for k in ("historyPath", "sendPath")):
        errors.append("messages contract")
    if set(messages["counterparts"]) != {"patient", "doctor"} \
            or len({messages["recipientField"], messages["textField"], messages["idField"]}) != 3 or not safe_name(messages["idField"]):
        errors.append("messages counterparts/fields")
    if not all(SAFE_NAME.fullmatch(k) and SAFE_VALUE.fullmatch(v) for k, v in messages["sendConstants"].items()):
        errors.append("messages send constants")
    assistant = contract["assistant"]
    if assistant["service"] not in services or not safe_path(assistant["path"]):
        errors.append("assistant contract")
    for section in contract["sections"]:
        sid, kind = section["id"], section["kind"]
        if kind not in KINDS or not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", sid):
            errors.append(f"{sid}: kind/id")
            continue
        if section["route"] and not safe_path(section["route"]):
            errors.append(f"{sid}: route")
        if sid not in copy["sections"]:
            errors.append(f"{sid}: no section title copy")
        if "reason" in section and section["reason"] not in copy["reasons"]:
            errors.append(f"{sid}: no reason copy")
        request = section.get("request")
        if kind == "website":
            if "reason" not in section or request:
                errors.append(f"{sid}: website sections need a reason and no request")
            continue
        if kind not in {"list", "summary", "search"}:
            if request or "items" in section or "summary" in section:
                errors.append(f"{sid}: native section must not carry a request")
            continue
        if not request or request["service"] not in services or not safe_path(request["path"].replace(placeholder, "subject")):
            errors.append(f"{sid}: request service/path")
            continue
        templates = list(request.get("query", {}).items()) + list(request.get("body", {}).items())
        if not all(SAFE_NAME.fullmatch(k) and (v == placeholder or SAFE_VALUE.fullmatch(v)) for k, v in templates):
            errors.append(f"{sid}: query/body template")
        if request["method"] == "GET" and "body" in request or request["method"] == "POST" and not request.get("body") \
                or request["method"] not in {"GET", "POST"}:
            errors.append(f"{sid}: method/body")
        items = section.get("items")
        if items:
            fields = items["listKeys"] + items["id"] + items["title"] + items["detail"] + items["date"] + items["status"]
            if not items["title"] or not all(safe_field(f) for f in fields) or not safe_name(items.get("owner", "x")):
                errors.append(f"{sid}: item fields")
        if "completeKey" in section and (not items or not safe_field(section["completeKey"])):
            errors.append(f"{sid}: complete key")
        for field in section.get("summary", []):
            if field["key"] not in copy["summary"] or not safe_field(field["path"]):
                errors.append(f"{sid}: summary {field['key']}")
        if kind == "summary" and (items or "summary" not in section):
            errors.append(f"{sid}: summary shape")
        if kind in {"list", "search"} and not items:
            errors.append(f"{sid}: list needs items")
        if kind == "search":
            rule = section.get("search")
            if not rule or rule["queryKey"] in request.get("query", {}) or not 1 <= rule["minLength"] <= rule["maxLength"] <= 200:
                errors.append(f"{sid}: search rule")
    covered = {section["route"] for section in contract["sections"] if section["route"]}
    missing = web_routes - covered
    if missing:
        errors.append("authenticated web routes without a section: " + ", ".join(sorted(missing)))
    return errors + role_errors(contract, web_roles())


def role_errors(contract, guarded):
    """A page belongs to the same roles in the app as behind the website's role guard."""
    routes = {section["id"]: section["route"] for section in contract["sections"]}
    offered = {}
    for role, sections in contract["roles"].items():
        for sid in sections:
            offered.setdefault(routes.get(sid), set()).add(role)
    return [f"{route}: app {sorted(offered.get(route, set()))}, website {sorted(roles)}"
            for route, roles in sorted(guarded.items()) if offered.get(route, set()) != roles]


def web_roles():
    source = (HUB / "src/App.tsx").read_text(encoding="utf-8")
    guards = re.findall(r'<Route path="(/[^":]*)" element=\{<RoleGuard allowedRoles=\{\[([^\]]*)\]\}>', source)
    return {path: {"doctor" if role == "practitioner" else role for role in re.findall(r"'([a-z]+)'", names)}
            for path, names in guards}


def web_routes():
    source = (HUB / "src/App.tsx").read_text(encoding="utf-8")
    return {path for path in re.findall(r'<Route path="(/[^"]*)"', source) if path not in PUBLIC and "/:" not in path}


def main():
    shared = NATIVE / "shared"
    contract = json.loads((shared / "mobile-workspace.json").read_text(encoding="utf-8"))
    copy = json.loads((shared / "mobile-workspace-content.json").read_text(encoding="utf-8"))
    config = json.loads((shared / "mobile-config.example.json").read_text(encoding="utf-8"))
    services = set(config["regions"]["US"]["services"])
    errors = check(contract, copy, services, web_routes())
    if errors:
        print("Workspace contract check failed:\n- " + "\n- ".join(errors))
        sys.exit(1)
    print(f"Workspace contract passed: {len(contract['sections'])} sections, {len(web_routes())} authenticated web routes covered.")


if __name__ == "__main__":
    main()
