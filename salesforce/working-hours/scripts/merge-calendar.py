#!/usr/bin/env python3
"""Add the dedicated referral calendar to fresh Salesforce Settings metadata."""

import argparse
import re
import xml.etree.ElementTree as ET
from pathlib import Path


NS = "http://soap.sforce.com/2006/04/metadata"
API_VERSION = "67.0"
NAME = "VeteranPCS Referral Hours"
DAYS = ("friday", "monday", "saturday", "sunday", "thursday", "tuesday", "wednesday")
EXPECTED = {
    "active": "true",
    "default": "false",
    "name": NAME,
    "timeZoneId": "America/Los_Angeles",
}
for day in DAYS:
    EXPECTED[f"{day}StartTime"] = "09:00:00.000Z"
    EXPECTED[f"{day}EndTime"] = "17:00:00.000Z"

ET.register_namespace("", NS)


def q(name):
    return f"{{{NS}}}{name}"


def read_settings(path):
    parser = ET.XMLParser(target=ET.TreeBuilder(insert_comments=True, insert_pis=True))
    root = ET.parse(path, parser=parser).getroot()
    if root.tag != q("BusinessHoursSettings"):
        raise ValueError("Expected a Salesforce BusinessHoursSettings document.")
    return root


def dedicated_entry(root):
    rows = root.findall(q("businessHours"))
    if len([row for row in rows if row.findtext(q("default")) == "true"]) != 1:
        raise ValueError("Expected one existing Salesforce default business-hours row in the fresh baseline.")

    for holiday in root.findall(q("holidays")):
        if any((ref.text or "").strip().casefold() == NAME.casefold() for ref in holiday.findall(q("businessHours"))):
            raise ValueError("A holiday references the dedicated referral calendar. Review the association in Salesforce Setup.")

    matches = [row for row in rows if row.findtext(q("name"), "").casefold() == NAME.casefold()]
    if len(matches) > 1:
        raise ValueError("The baseline contains multiple rows for the dedicated calendar.")
    if not matches:
        return None

    row = matches[0]
    for key, expected in EXPECTED.items():
        values = row.findall(q(key))
        if len(values) != 1:
            raise ValueError(f"The existing referral calendar has a missing or repeated {key} value.")
        value = values[0].text or ""
        if key.endswith("Time"):
            value = re.sub(r"(?<=:\d\d)(?:\.0+)?Z$", ".000Z", value)
        if value != expected:
            raise ValueError(f"The existing referral calendar has an unexpected {key} value.")
    return row


def add_calendar(root):
    if dedicated_entry(root) is not None:
        return False

    row = ET.Element(q("businessHours"))
    for key, value in sorted(EXPECTED.items()):
        ET.SubElement(row, q(key)).text = value
    last_calendar = root.findall(q("businessHours"))[-1]
    root.insert(list(root).index(last_calendar) + 1, row)
    return True


def element_signature(element, exclude=None):
    return (
        element.tag,
        tuple(sorted(element.attrib.items())),
        element.text if element.text and element.text.strip() else None,
        tuple(element_signature(child) for child in element if isinstance(child.tag, str) and child is not exclude),
    )


def verify_readback(actual, baseline=None):
    calendar = dedicated_entry(actual)
    if calendar is None:
        raise ValueError("The dedicated referral calendar is missing.")
    if baseline is not None and element_signature(actual, exclude=calendar) != element_signature(
        baseline, exclude=dedicated_entry(baseline)
    ):
        raise ValueError("Business hours or holiday settings outside the dedicated calendar differ from the baseline.")


def write_xml(root, path):
    with path.open("xb") as output:
        ET.indent(root, space="    ")
        ET.ElementTree(root).write(output, encoding="utf-8", xml_declaration=True)
        output.write(b"\n")


def write_package(root, directory):
    directory.mkdir(parents=True)
    settings = directory / "settings"
    settings.mkdir()
    write_xml(root, settings / "BusinessHours.settings")
    manifest = ET.Element(q("Package"))
    types = ET.SubElement(manifest, q("types"))
    ET.SubElement(types, q("members")).text = "BusinessHours"
    ET.SubElement(types, q("name")).text = "Settings"
    ET.SubElement(manifest, q("version")).text = API_VERSION
    write_xml(manifest, directory / "package.xml")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True, help="Fresh per-org BusinessHours.settings retrieval")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--output", type=Path, help="New BusinessHours.settings path for a settings-only deployment")
    mode.add_argument("--package-output", type=Path, help="New directory for a Settings/BusinessHours-only MDAPI package")
    mode.add_argument("--verify", action="store_true", help="Verify the exact active calendar and absence of holiday assignments")
    parser.add_argument("--compare-baseline", type=Path, help="Pre-deployment retrieval to compare with the readback in --verify mode")
    args = parser.parse_args()
    if args.compare_baseline and not args.verify:
        parser.error("--compare-baseline requires --verify.")

    try:
        root = read_settings(args.baseline)
        if args.verify:
            baseline = read_settings(args.compare_baseline) if args.compare_baseline else None
            verify_readback(root, baseline)
            suffix = " Existing business hours and holidays match the pre-deployment baseline." if baseline is not None else ""
            print("Verified the dedicated referral calendar and zero associated holidays." + suffix)
            return
        added = add_calendar(root)
        if args.package_output:
            write_package(root, args.package_output)
        else:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            write_xml(root, args.output)
        print("Added the dedicated referral calendar." if added else "The dedicated referral calendar already matches.")
    except (OSError, ET.ParseError, ValueError) as err:
        parser.error(str(err))


if __name__ == "__main__":
    main()
