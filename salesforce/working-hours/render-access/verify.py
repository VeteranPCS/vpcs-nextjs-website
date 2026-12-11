"""Check the complete scoped permission metadata retrieved after the field-read deployment."""
import argparse
import collections
from pathlib import Path
import xml.etree.ElementTree as ET

from prepare import FIELD, GROUP, PERMISSION, members, tag


def signature(node):
    return node.tag, (node.text or "").strip(), tuple(sorted(map(signature, node), key=repr))


def normalize_profile(root):
    # Salesforce drops personAccountDefault flags emitted on non-Account record types.
    # Compare record type visibility and ordinary defaults exactly, along with all remaining grants.
    for entry in root.findall(tag("recordTypeVisibilities")):
        special = entry.find(tag("personAccountDefault"))
        if special is not None and not entry.findtext(tag("recordType"), "").startswith("Account."):
            entry.remove(special)


def verify(target, intended, actual):
    settings = [Path("profiles", name + ".profile") for name in members(target)["Profile"]]
    settings += [Path("permissionsetgroups", GROUP + ".permissionsetgroup"), Path("permissionsets", PERMISSION + ".permissionset")]
    for name in settings:
        expected = ET.parse(intended / name).getroot()
        installed = ET.parse(actual / name).getroot()
        if name.suffix == ".profile":
            normalize_profile(expected)
            normalize_profile(installed)
        if name.suffix == ".permissionsetgroup":
            if installed.findtext(tag("status")) != "Updated":
                raise ValueError("Wait for the base permission-set group to recalculate.")
        if signature(expected) != signature(installed):
            raise ValueError(f"Scoped permission preimage mismatch in {name}.")
    permission = ET.parse(actual / settings[-1]).getroot()
    if collections.Counter(c.tag for c in permission) != collections.Counter(
            [tag("fieldPermissions"), tag("label"), tag("hasActivationRequired")]):
        raise ValueError("The dedicated set contains an unexpected grant.")
    if permission.findtext(tag("fieldPermissions") + "/" + tag("field")) != FIELD:
        raise ValueError("Unexpected field in the dedicated set.")
    print("All target profile grants, group memberships and the field-only set match the reviewed package.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=("production", "webdev"))
    parser.add_argument("--package", type=Path, required=True)
    parser.add_argument("--retrieved", type=Path, required=True)
    args = parser.parse_args()
    verify(args.target, args.package, args.retrieved)
