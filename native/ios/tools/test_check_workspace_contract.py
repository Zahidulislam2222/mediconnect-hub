"""Unit tests for check_workspace_contract.py: the real contract passes and each mutation is caught."""
from pathlib import Path
import copy as clone
import json
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_workspace_contract as gate  # noqa: E402

SHARED = gate.NATIVE / "shared"


def load():
    contract = json.loads((SHARED / "mobile-workspace.json").read_text(encoding="utf-8"))
    text = json.loads((SHARED / "mobile-workspace-content.json").read_text(encoding="utf-8"))
    config = json.loads((SHARED / "mobile-config.example.json").read_text(encoding="utf-8"))
    return contract, text, set(config["regions"]["US"]["services"]), gate.web_routes()


def section(contract, sid):
    return next(s for s in contract["sections"] if s["id"] == sid)


class WorkspaceContractGateTests(unittest.TestCase):
    def setUp(self):
        self.contract, self.copy, self.services, self.routes = load()

    def errors(self, contract=None, text=None, routes=None):
        return gate.check(contract or self.contract, text or self.copy, self.services,
                          self.routes if routes is None else routes)

    def mutated(self, change):
        contract = clone.deepcopy(self.contract)
        change(contract)
        return self.errors(contract)

    def test_current_contract_passes(self):
        self.assertEqual(self.errors(), [])

    def test_a_page_offered_to_another_role_than_on_the_website_is_caught(self):
        self.assertGreaterEqual(len(gate.web_roles()), 30)

        def patients_scan(contract):
            contract["roles"]["doctor"].remove("pharmacy-scan")
            contract["roles"]["patient"].append("pharmacy-scan")
        self.assertIn("/pharmacy/scan: app ['patient'], website ['doctor']", self.mutated(patients_scan))
        self.assertTrue(self.mutated(lambda contract: contract["roles"]["staff"].append("subscription")))

    def test_unknown_service_fails(self):
        self.assertTrue(self.mutated(lambda c: section(c, "billing")["request"].update(service="unknown")))

    def test_unsafe_path_fails(self):
        self.assertTrue(self.mutated(lambda c: section(c, "billing")["request"].update(path="/billing/../admin")))

    def test_dotted_row_owner_fails(self):
        self.assertTrue(self.mutated(lambda c: section(c, "billing")["items"].update(owner="patient.id")))

    def test_unsafe_or_misplaced_complete_key_fails(self):
        self.assertTrue(self.mutated(lambda c: section(c, "admin-audit").update(completeKey="a/b")))
        self.assertTrue(self.mutated(lambda c: section(c, "doctor-profile").update(completeKey="complete")))

    def test_get_with_body_fails(self):
        self.assertTrue(self.mutated(lambda c: section(c, "billing")["request"].update(body={"a": "b"})))

    def test_missing_title_copy_fails(self):
        text = clone.deepcopy(self.copy)
        del text["sections"]["billing"]
        self.assertTrue(self.errors(text=text))

    def test_uncovered_web_route_fails(self):
        self.assertTrue(self.errors(routes=self.routes | {"/new-protected-page"}))

    def test_unknown_role_section_fails(self):
        self.assertTrue(self.mutated(lambda c: c["roles"]["patient"].append("missing-section")))


if __name__ == "__main__":
    unittest.main()
