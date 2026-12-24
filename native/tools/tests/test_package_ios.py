import plistlib
import sys
import unittest
from pathlib import Path

NATIVE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(NATIVE / "tools"))
from package_ios import check_app, passed  # noqa: E402


class PackageTest(unittest.TestCase):
    good = {"CFBundleIdentifier": "com.example.app", "MediConnectResidency": "EU", "CFBundleShortVersionString": "0.1.0"}

    def test_refuses_an_app_without_its_own_region_or_version(self):
        self.assertEqual(check_app(self.good, "EU"), "com.example.app")
        for change in ({"MediConnectResidency": "US"}, {"MediConnectResidency": ""}, {"CFBundleShortVersionString": ""}):
            with self.assertRaises(SystemExit):
                check_app({**self.good, **change}, "EU")
        with self.assertRaises(SystemExit):
            check_app({key: value for key, value in self.good.items() if key != "MediConnectResidency"}, "EU")

    def test_a_skipped_test_of_the_packed_app_is_no_proof(self):
        line = "Test Case '-[NativeUITests.PackagedAppUITests testPackedAppReachesItsSignInService]' {} (9.1 seconds)."
        self.assertTrue(passed(line.format("passed")))
        self.assertFalse(passed(line.format("skipped") + "\n** TEST SUCCEEDED **"))

    def test_the_project_takes_the_region_from_the_file(self):
        self.assertEqual(plistlib.loads((NATIVE / "ios/Info.plist").read_bytes()), {"MediConnectResidency": "$(MEDICONNECT_RESIDENCY)"})
        self.assertIn("INFOPLIST_FILE: Info.plist", (NATIVE / "ios/project.yml").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
