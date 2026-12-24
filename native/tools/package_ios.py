"""Builds the release variant of both regional apps for the iPhone simulator, starts each one and packs it. macOS/Xcode only.
Usage: python3 native/tools/package_ios.py OUTPUT_FOLDER   (after prepare_ios_resources.py and xcodegen)
Apple installs an app on a real iPhone only with a paid developer membership, so this makes no device build."""
from pathlib import Path
import json
import os
import plistlib
import re
import subprocess
import sys
import time
from public_config import EXAMPLE, check
from run_ios_gates import CONFIG, NATIVE, prepare_packages

START_SECONDS = 20
TEST_SECONDS = 600


def run(*command, **options):
    return subprocess.run(command, check=True, timeout=CONFIG["gateTimeoutSeconds"], **options)


def simulator():
    devices = json.loads(run("xcrun", "simctl", "list", "devices", "available", "--json", capture_output=True, text=True).stdout)["devices"]
    return next(device["udid"] for runtime in sorted(devices, reverse=True) if "iOS" in runtime for device in devices[runtime] if device["name"].startswith("iPhone"))


def check_app(info, residency):
    """The bundle identifier of a built app that knows its region and version. Without a region it opens and cannot connect."""
    if info.get("MediConnectResidency") != residency or not info.get("CFBundleShortVersionString"):
        raise SystemExit(f"The {residency} app was built without its region or version.")
    return info["CFBundleIdentifier"]


def drive(project, phone, data, bundle, log):
    """Runs the test of the installed app. Xcode counts a skipped test as a success, so the log must say that it passed."""
    with log.open("w", encoding="utf-8") as output:
        subprocess.run(["xcodebuild", "-project", str(project), "-scheme", "PackagedApp", "-destination", f"platform=iOS Simulator,id={phone}",
                        "-derivedDataPath", str(data / "packaged"), "-clonedSourcePackagesDirPath", str(data / "SourcePackages"), "-parallel-testing-enabled", "NO",
                        "-test-timeouts-enabled", "YES", "-maximum-test-execution-time-allowance", str(TEST_SECONDS), "CODE_SIGNING_ALLOWED=NO", "test"],
                       check=False, timeout=CONFIG["gateTimeoutSeconds"], stdout=output, stderr=subprocess.STDOUT, env={**os.environ, "TEST_RUNNER_PACKAGED_APP": bundle})
    text = log.read_text(encoding="utf-8", errors="replace")
    print(text[-4000:], flush=True)
    if not passed(text):
        raise SystemExit("The packed app was not shown to reach its sign-in service.")


def passed(log):
    return re.search(r"testPackedAppReachesItsSignInService\]?'? passed", log) is not None


def main():
    output = Path(sys.argv[1]).resolve()
    output.mkdir(parents=True, exist_ok=True)
    settings = check(json.loads((NATIVE / "ios/Resources/mobile-config.json").read_text(encoding="utf-8")), json.loads(EXAMPLE.read_text(encoding="utf-8")))
    if settings["signUp"] != "closed":
        raise SystemExit("The demonstration is by invitation: the package needs signUp closed.")
    project, data = NATIVE / "ios/MediConnect.xcodeproj", NATIVE / "ios/DerivedData"
    data.mkdir(exist_ok=True)
    prepare_packages(project, data)
    phone = simulator()
    subprocess.run(["xcrun", "simctl", "boot", phone], check=False)
    run("xcrun", "simctl", "bootstatus", phone, "-b")
    for scheme in CONFIG["iosSchemes"]:
        residency = scheme.rsplit("-", 1)[1]
        # Signed locally ("-"), which needs no account; without any signature the app could not store its sign-in.
        run("xcodebuild", "-project", str(project), "-scheme", scheme, "-configuration", f"{residency}Release", "-destination", "generic/platform=iOS Simulator",
            "-derivedDataPath", str(data), "CODE_SIGN_IDENTITY=-", "CODE_SIGN_STYLE=Manual", "DEVELOPMENT_TEAM=", "build")
        app = data / f"Build/Products/{residency}Release-iphonesimulator/MediConnectApp.app"
        bundle = check_app(plistlib.loads((app / "Info.plist").read_bytes()), residency)
        run("ditto", "-c", "-k", "--keepParent", str(app), str(output / f"MediConnect-iOS-simulator-{residency}.zip"))
        run("xcrun", "simctl", "install", phone, str(app))
        run("xcrun", "simctl", "launch", phone, bundle)
        time.sleep(START_SECONDS)
        run("xcrun", "simctl", "io", phone, "screenshot", str(output / f"ios-{residency}.png"))
        # Fails when the app is no longer running.
        run("xcrun", "simctl", "terminate", phone, bundle)
        drive(project, phone, data, bundle, output / f"reach-{residency}.log")
    print("Both simulator packages were built, started, packed and reached their sign-in service.")


if __name__ == "__main__":
    main()
