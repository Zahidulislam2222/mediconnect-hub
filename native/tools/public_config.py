"""Writes the phone apps' settings from the public settings of a connected website build, so all four apps use the same services.
Usage: python native/tools/public_config.py CONNECTED_SETTINGS_JSON OUTPUT_JSON   (local/mobile-config.json is ignored by Git)"""
from pathlib import Path
import json
import re
import sys

SERVICES = ("patient", "doctor", "booking", "communication", "staff", "admin")
EXAMPLE = Path(__file__).resolve().parents[1] / "shared/mobile-config.example.json"


def check(config, example):
    """Refuses settings that are not exactly the public ones: whatever is in this file can be read by anybody who has the app."""
    def same_fields(found, wanted, path):
        if not isinstance(wanted, dict):
            if type(found) is not type(wanted) or (isinstance(found, str) and not found.strip()):
                raise ValueError(f"Missing or invalid setting: {path}")
            return
        if not isinstance(found, dict) or set(found) != set(wanted):
            raise ValueError(f"Unexpected or missing settings in: {path or 'the document'}")
        for name in wanted:
            same_fields(found[name], wanted[name], f"{path}.{name}".strip("."))

    same_fields(config, example, "")
    key = config["payments"]["publishableKey"]
    if key.startswith(("sk_", "rk_")):
        raise ValueError("A secret Stripe key never belongs in an app")
    if not re.fullmatch(r"pk_test_[A-Za-z0-9]{10,200}", key):
        raise ValueError("Only a public Stripe test key belongs in a demonstration build")
    if config["signUp"] not in {"open", "closed"}:
        raise ValueError("Invalid setting: signUp")
    for region in config["regions"].values():
        if not all(address.startswith("https://") for address in [region["issuer"], region["patientStorage"]["endpoint"], *region["services"].values()]):
            raise ValueError("Every service address must start with https://")
    return config


def mobile_config(web, example):
    def value(name):
        found = web.get(name, "")
        if not isinstance(found, str) or not found.strip():
            raise ValueError(f"Missing public setting: {name}")
        return found.strip()

    result = {**example, "signUp": value("VITE_SIGN_UP"), "payments": {"publishableKey": value("VITE_STRIPE_PUBLISHABLE_KEY")}, "regions": {}}
    for label in ("US", "EU"):
        region, pool = value(f"VITE_AWS_REGION_{label}"), value(f"VITE_COGNITO_USER_POOL_ID_{label}")
        result["regions"][label] = {
            "awsRegion": region, "userPoolId": pool,
            # One client signs in every role; the services read the role from the token's group.
            "clientId": value(f"VITE_COGNITO_CLIENT_PATIENT_{label}"),
            "issuer": f"https://cognito-idp.{region}.amazonaws.com/{pool}",
            "identityPoolId": value(f"VITE_COGNITO_IDENTITY_POOL_ID_{label}"),
            "patientStorage": {"endpoint": f"https://{value(f'VITE_S3_PATIENT_DATA_BUCKET_{label}')}.s3.{region}.amazonaws.com", "region": region},
            "services": {name: value(f"VITE_{name.upper()}_SERVICE_URL_{label}") for name in SERVICES},
        }
    return check(result, example)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    settings = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    output = Path(sys.argv[2])
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(mobile_config(settings.get("env", settings), json.loads(EXAMPLE.read_text(encoding="utf-8"))), indent=2) + "\n", encoding="utf-8")
    print("Wrote the phone settings. Values were not logged.")
