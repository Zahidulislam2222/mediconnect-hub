import json
import sys
import unittest
from pathlib import Path

NATIVE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(NATIVE / "tools"))
from public_config import check, mobile_config  # noqa: E402

EXAMPLE = json.loads((NATIVE / "shared/mobile-config.example.json").read_text(encoding="utf-8"))


def web():
    values = {"VITE_SIGN_UP": "closed", "VITE_STRIPE_PUBLISHABLE_KEY": "pk_test_syntheticKey"}
    for label, region in (("US", "us-east-1"), ("EU", "eu-central-1")):
        values |= {f"VITE_AWS_REGION_{label}": region, f"VITE_COGNITO_USER_POOL_ID_{label}": f"{region}_testpool", f"VITE_COGNITO_CLIENT_PATIENT_{label}": "testclient",
                   f"VITE_COGNITO_IDENTITY_POOL_ID_{label}": f"{region}:00000000-0000-0000-0000-000000000001", f"VITE_S3_PATIENT_DATA_BUCKET_{label}": f"test-{label.lower()}"}
        values |= {f"VITE_{name}_SERVICE_URL_{label}": f"https://{name.lower()}-{label.lower()}.example.test" for name in ("PATIENT", "DOCTOR", "BOOKING", "COMMUNICATION", "STAFF", "ADMIN")}
    return values


class PublicConfigTest(unittest.TestCase):
    def test_fills_exactly_the_fields_of_the_example(self):
        made = mobile_config(web(), EXAMPLE)
        self.assertEqual(set(made), set(EXAMPLE))
        for label in ("US", "EU"):
            self.assertEqual(set(made["regions"][label]), set(EXAMPLE["regions"][label]))
            self.assertEqual(set(made["regions"][label]["services"]), set(EXAMPLE["regions"][label]["services"]))
        self.assertEqual(made["signUp"], "closed")
        self.assertEqual(made["regions"]["EU"]["issuer"], "https://cognito-idp.eu-central-1.amazonaws.com/eu-central-1_testpool")

    def test_refuses_a_missing_value_and_any_key_that_is_not_a_public_test_key(self):
        for change in ({"VITE_SIGN_UP": ""}, {"VITE_SIGN_UP": "maybe"}, {"VITE_PATIENT_SERVICE_URL_EU": " "}, {"VITE_STRIPE_PUBLISHABLE_KEY": "pk_live_syntheticKey"}):
            with self.assertRaises(ValueError):
                mobile_config({**web(), **change}, EXAMPLE)

    def test_refuses_a_package_with_anything_that_is_not_a_known_public_setting(self):
        good = mobile_config(web(), EXAMPLE)
        self.assertEqual(check(good, EXAMPLE), good)
        for change in ({"secret": "x"}, {"payments": {"publishableKey": "pk_test_syntheticKey", "secretKey": "x"}},
                       {"regions": {"US": good["regions"]["US"]}}, {"signUp": ""}, {"regions": {**good["regions"], "EU": {**good["regions"]["EU"], "issuer": "http://issuer.example.test"}}}):
            with self.assertRaises(ValueError):
                check({**good, **change}, EXAMPLE)

    def test_names_a_secret_payment_key_as_the_reason(self):
        for prefix in ("sk_x", "rk_x"):
            with self.assertRaisesRegex(ValueError, "secret Stripe key"):
                mobile_config({**web(), "VITE_STRIPE_PUBLISHABLE_KEY": prefix}, EXAMPLE)


if __name__ == "__main__":
    unittest.main()
