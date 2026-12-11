"""Build the reviewed referral delta with the selected org's transport and template boundaries."""
import argparse
import hashlib
import json
import runpy
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

NS = "http://soap.sforce.com/2006/04/metadata"
ET.register_namespace("", NS)
ROOT = Path(__file__).resolve().parents[1]
BASE = "bae4595a5b0c2c7dfbb622e93d3f18c5171836e5"
LIVE_CLOSING_FIX = {
    "VpcsNotificationEmail": "f1b42e5bed6866fbd2c3409b06b0408da03868534b59609b557ce79767276694",
    "VpcsReferralClosingFlowsTest": "6a389be34cb5603fd1748b032fe3485138b9f3236f7be8286850a4caaa34be17",
}


def member_value(node, name):
    return node.findtext(f"{{{NS}}}{name}")


def transport_overlay(name, candidate, production, webdev, patch):
    if name == "AgentPortalReminderBatch":
        transform = lambda text: patch["transplant_legacy_reminder"](text, webdev)
    elif name == "VpcsRegionalSmsWorker":
        transform = patch["patch_sms_worker"]
    elif name == "VpcsNotificationEmail":
        start = "            if (simulate && testOutcomes == null) {"
        sandbox_start = "            Boolean sandboxCapture = !Test.isRunningTest();"
        end = "            if (summary) {"
        original = production[production.index(start):production.index(end, production.index(start))]
        contained = webdev[webdev.index(sandbox_start):webdev.index(end, webdev.index(sandbox_start))]
        if "WebdevWorkingHoursEmailPermit.sendOrCapture" not in contained:
            raise ValueError("Missing WebDev recipient and capture boundary.")
        transform = lambda text: patch["replace_once"](text, original, contained)
    else:
        raise ValueError(f"Unreviewed environment difference in {name}.")
    if transform(production).strip() != webdev.strip():
        raise ValueError(f"Live WebDev {name} has additional changes. Reconcile them before building.")
    return transform(candidate)


def build(args):
    org = args.webdev_baseline or args.production_baseline
    out = args.output.resolve()
    if out.exists() or not out.parent.is_dir():
        raise ValueError("Use a new output directory in the private release directory.")
    for baseline in filter(None, (args.production_baseline, args.webdev_baseline)):
        flow = baseline / "flows/Lead_BeforeUpsert.flow"
        if hashlib.sha256(flow.read_bytes()).hexdigest() != "6f63efc9d1b927104367e5acccf40510fed823306be3e117d0956a0b0eaf97be":
            raise ValueError("Live Lead_BeforeUpsert changed. Reconcile the assignment and recipient paths before building.")
    manifest = ROOT / "referral-delivery.xml"
    patch = runpy.run_path(str(ROOT / "sandbox/prepare.py"))
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        staging = Path(temp) / "package"
        project = Path(temp) / "source-project"
        shutil.copytree(ROOT / "metadata", project / "src")
        visibility = ROOT / "operator-visibility/metadata/permissionsets/VPCS_Referral_Hours_Visibility.permissionset-meta.xml"
        shutil.copyfile(visibility, project / "src/permissionsets" / visibility.name)
        (project / "sfdx-project.json").write_text(json.dumps({"packageDirectories": [{"path": "src", "default": True}],
                                                             "sourceApiVersion": "67.0"}))
        subprocess.run([args.sf, "project", "convert", "source",
                        "--manifest", str(manifest), "--output-dir", str(staging), "--api-version", "67.0"],
                       cwd=project, check=True)
        def inventory(path):
            return {(member_value(kind, "name"), member.text)
                    for kind in ET.parse(path).findall(f"{{{NS}}}types")
                    for member in kind.findall(f"{{{NS}}}members")}
        if inventory(staging / "package.xml") != inventory(manifest):
            raise ValueError("Converted package differs from the reviewed manifest.")
        for cls in (staging / "classes").glob("*.cls"):
            relative = Path("classes") / cls.name
            prod = args.production_baseline / relative
            base = subprocess.run(["git", "show", BASE + ":salesforce/working-hours/metadata/" + str(relative)],
                                  cwd=ROOT, text=True, capture_output=True)
            if base.returncode and prod.exists():
                base = subprocess.run(["git", "show", BASE + ":salesforce/routing/metadata/" + str(relative)],
                                      cwd=ROOT, text=True, capture_output=True)
            if base.returncode == 0:
                live = prod.read_text().strip()
                if (live != base.stdout.strip() and hashlib.sha256(live.encode()).hexdigest() != LIVE_CLOSING_FIX.get(cls.stem)):
                    raise ValueError(f"Production {cls.stem} changed. Reconcile it before packaging.")
            elif prod.exists() or (org / relative).exists():
                raise ValueError(f"Expected new class {cls.stem} already exists. Review the live member.")
            if args.webdev_baseline and prod.exists():
                live, sandbox = prod.read_text(), (org / relative).read_text()
                if live.strip() != sandbox.strip():
                    cls.write_text(transport_overlay(cls.stem, cls.read_text(), live, sandbox, patch))
        if args.webdev_baseline:
            shutil.copytree(ROOT / "sandbox/email", staging / "email", dirs_exist_ok=True)
            fieldfile = Path("objects/SMS_Message_Queue__c.object")
            def picklist(root):
                field, = [f for f in root.findall(f"{{{NS}}}fields") if member_value(f, "fullName") == "Status__c"]
                return field.find(f".//{{{NS}}}valueSetDefinition")
            obj = ET.parse(staging / fieldfile)
            current = picklist(ET.parse(org / fieldfile)).findall(f"{{{NS}}}value")
            desired = picklist(obj)
            names = {member_value(v, "fullName") for v in desired.findall(f"{{{NS}}}value")}
            if {member_value(v, "fullName") for v in current} != (names - {"Canceled"}) | {"Captured"}:
                raise ValueError("Unexpected live SMS statuses.")
            captured, = [v for v in current if member_value(v, "fullName") == "Captured"]
            desired.append(captured)
            obj.write(staging / fieldfile, encoding="utf-8", xml_declaration=True)
        shutil.move(staging, out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--production-baseline", type=Path, required=True, help="Fresh unpackaged production MDAPI retrieval")
    parser.add_argument("--webdev-baseline", type=Path, help="Fresh unpackaged WebDev MDAPI retrieval for a capture build")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--sf", default="sf")
    build(parser.parse_args())
