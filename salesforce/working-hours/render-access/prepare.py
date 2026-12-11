"""Build an org-bound MDAPI package changing only referral-link revision read access."""
import argparse
import json
from pathlib import Path
import xml.etree.ElementTree as ET

NS = "http://soap.sforce.com/2006/04/metadata"
ET.register_namespace("", NS)
FIELD = "Lead.Referral_Offer_Link_Revision__c"
FORMULA = "TEXT(BLANKVALUE(Referral_Assignment_Sequence__c, 1))"
PERMISSION = "VPCS_Referral_Offer_Link_Read"
GROUP = "BASE_Standard_VPCS_User"
ORG = {"webdev": "00Djg000000EK8YEAW", "production": "00D4x000003yaV2EAI"}
def tag(value):
    return f"{{{NS}}}{value}"


def members(target):
    profiles = ["VeteranPCS Site Profile"]
    if target == "webdev":
        profiles.append("Closing Forms QA Profile")
    return {"CustomField": [FIELD], "PermissionSet": [PERMISSION], "PermissionSetGroup": [GROUP], "Profile": profiles}


def write(root, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    ET.indent(root, space="    ")
    ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)


def manifest(target, path, include_sequence=False):
    root = ET.Element(tag("Package"))
    for kind, names in members(target).items():
        if include_sequence and kind == "CustomField":
            names = [*names, "Lead.Referral_Assignment_Sequence__c"]
        node = ET.SubElement(root, tag("types"))
        for name in sorted(names):
            ET.SubElement(node, tag("members")).text = name
        ET.SubElement(node, tag("name")).text = kind
    ET.SubElement(root, tag("version")).text = "67.0"
    write(root, path)


def inventory(path):
    return {(t.findtext(tag("name")), m.text) for t in ET.parse(path).getroot().findall(tag("types"))
            for m in t.findall(tag("members"))}


def access(root, enable):
    entries = [row for row in root.findall(tag("fieldPermissions")) if row.findtext(tag("field")) == FIELD]
    if len(entries) > 1:
        raise ValueError("Duplicate field grant in the live baseline.")
    if entries:
        row = entries[0]
    else:
        row = ET.Element(tag("fieldPermissions"))
        children = list(root)
        index = next((i for i, child in enumerate(children) if child.tag > row.tag), len(children))
        root.insert(index, row)
        for key, value in (("editable", "false"), ("field", FIELD), ("readable", "false")):
            ET.SubElement(row, tag(key)).text = value
    if row.findtext(tag("editable")) != "false":
        raise ValueError("Unexpected editable formula grant.")
    if enable:
        row.find(tag("readable")).text = "true"


def build(args):
    identity = json.loads(args.identity.read_text())["result"]["records"]
    if len(identity) != 1 or identity[0]["Id"] != ORG[args.target] or identity[0]["IsSandbox"] != (args.target == "webdev"):
        raise ValueError("Identity evidence does not match the requested org.")
    target = args.output
    if target.exists():
        raise ValueError("Choose an unused package directory.")
    if args.baseline is None:
        raise ValueError("Supply the freshly retrieved org-scoped metadata.")
    retrieved = inventory(args.baseline / "package.xml")
    expected = {(kind, name) for kind, names in members(args.target).items() for name in names}
    # The field may arrive in the same core release, so a pre-release Production retrieve can omit it.
    if retrieved - expected or (expected - retrieved) - {("CustomField", FIELD), ("PermissionSet", PERMISSION)}:
        raise ValueError("The input retrieval must contain only the selected field and the target principals.")
    settings = [Path("profiles", name + ".profile") for name in members(args.target)["Profile"]]
    roots = {p: ET.parse(args.baseline / p).getroot() for p in settings}
    for node in roots.values():
        access(node, args.operation == "enable")
    group_path = Path("permissionsetgroups", GROUP + ".permissionsetgroup")
    group = ET.parse(args.baseline / group_path).getroot()
    current = [child.text for child in group.findall(tag("permissionSets"))]
    if "VPCSStandardUserPermissionSetfromProfile" not in current or PERMISSION in current:
        raise ValueError("Unexpected base-group preimage. Use a verified original preimage.")
    if args.operation == "enable":
        members_in_group = group.findall(tag("permissionSets"))
        index = list(group).index(members_in_group[-1]) + 1
        new_member = ET.Element(tag("permissionSets"))
        new_member.text = PERMISSION
        group.insert(index, new_member)
    roots[group_path] = group
    perm_path = Path("permissionsets", PERMISSION + ".permissionset")
    if (args.baseline / perm_path).exists():
        raise ValueError("The dedicated permission set already exists in this preimage.")
    perm = ET.Element(tag("PermissionSet"))
    ET.SubElement(perm, tag("hasActivationRequired")).text = "false"
    ET.SubElement(perm, tag("label")).text = "VPCS Referral Offer Link Read"
    access(perm, args.operation == "enable")
    roots[perm_path] = perm
    source = ET.parse(args.field).getroot()
    if (source.findtext(tag("fullName")) != FIELD.split(".")[1] or source.findtext(tag("formula")) != FORMULA
            or source.findtext(tag("type")) != "Text"):
        raise ValueError("Unexpected referral revision formula source.")
    obj = ET.Element(tag("CustomObject"))
    source.tag = tag("fields")
    obj.append(source)
    if args.pre_core_check:
        if args.target != "production" or args.operation != "enable" or (args.baseline / "objects/Lead.object").exists():
            raise ValueError("Use the prerequisite only for pre-core Production validation.")
        backing = ET.parse(args.field.with_name("Referral_Assignment_Sequence__c.field-meta.xml")).getroot()
        if backing.findtext(tag("type")) != "Number" or backing.findtext(tag("fullName")) != "Referral_Assignment_Sequence__c":
            raise ValueError("Missing expected sequence field source.")
        backing.tag = tag("fields")
        obj.insert(0, backing)
    write(obj, target / "objects/Lead.object")
    for path, root in roots.items():
        write(root, target / path)
    manifest(args.target, target / "package.xml", args.pre_core_check)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("manifest", "enable", "rollback"))
    parser.add_argument("target", choices=tuple(ORG))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--pre-core-check", action="store_true", help="Include the backing field for pre-core Production check-only")
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--identity", type=Path)
    parser.add_argument("--field", type=Path, default=Path(__file__).resolve().parents[1]
                        / "metadata/objects/Lead/fields/Referral_Offer_Link_Revision__c.field-meta.xml")
    args = parser.parse_args()
    if args.operation == "manifest":
        manifest(args.target, args.output)
    else:
        build(args)
