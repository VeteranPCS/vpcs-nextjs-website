#!/usr/bin/env python3

import runpy
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path


CALENDAR = runpy.run_path(str(Path(__file__).with_name("merge-calendar.py")))
q = CALENDAR["q"]
NAME = CALENDAR["NAME"]
add_calendar = CALENDAR["add_calendar"]
dedicated_entry = CALENDAR["dedicated_entry"]
verify_readback = CALENDAR["verify_readback"]
write_package = CALENDAR["write_package"]


def baseline():
    root = ET.Element(q("BusinessHoursSettings"))
    default = ET.SubElement(root, q("businessHours"))
    ET.SubElement(default, q("active")).text = "true"
    ET.SubElement(default, q("default")).text = "true"
    ET.SubElement(default, q("name")).text = "Default"
    unrelated = ET.SubElement(root, q("businessHours"))
    ET.SubElement(unrelated, q("default")).text = "false"
    ET.SubElement(unrelated, q("name")).text = "Another calendar"
    holiday = ET.SubElement(root, q("holidays"))
    ET.SubElement(holiday, q("businessHours")).text = "Another calendar"
    ET.SubElement(holiday, q("name")).text = "Another calendar's holiday"
    return root


class MergeCalendarTest(unittest.TestCase):
    def test_adds_one_calendar_and_preserves_existing_settings(self):
        root = baseline()
        prior = [ET.tostring(child) for child in root]
        self.assertTrue(add_calendar(root))
        calendar = dedicated_entry(root)
        self.assertEqual([q("businessHours")] * 3 + [q("holidays")], [child.tag for child in root])
        self.assertEqual(prior, [ET.tostring(child) for child in root if child is not calendar])
        self.assertEqual("09:00:00.000Z", calendar.findtext(q("saturdayStartTime")))
        self.assertEqual("17:00:00.000Z", calendar.findtext(q("sundayEndTime")))
        self.assertFalse(add_calendar(root))
        self.assertEqual(3, len(root.findall(q("businessHours"))))

    def test_refuses_an_associated_holiday_without_editing_any_row(self):
        root = baseline()
        ET.SubElement(root.find(q("holidays")), q("businessHours")).text = NAME.lower()
        prior = ET.tostring(root)
        with self.assertRaisesRegex(ValueError, "holiday references"):
            add_calendar(root)
        self.assertEqual(prior, ET.tostring(root))

    def test_refuses_conflicting_named_row(self):
        root = baseline()
        add_calendar(root)
        dedicated_entry(root).find(q("timeZoneId")).text = "America/Denver"
        with self.assertRaisesRegex(ValueError, "unexpected timeZoneId"):
            add_calendar(root)

    def test_refuses_case_variant_named_row(self):
        root = baseline()
        add_calendar(root)
        dedicated_entry(root).find(q("name")).text = NAME.lower()
        with self.assertRaisesRegex(ValueError, "unexpected name"):
            add_calendar(root)

    def test_rejects_missing_default_as_an_incomplete_baseline(self):
        root = baseline()
        root.remove(root.find(q("businessHours")))
        with self.assertRaisesRegex(ValueError, "existing Salesforce default"):
            add_calendar(root)

    def test_settings_package_contains_only_business_hours_and_reproduces(self):
        original = baseline()
        original.insert(0, ET.Comment("Preserve existing settings comments when writing."))
        with tempfile.TemporaryDirectory() as tmp:
            first = Path(tmp) / "first"
            second = Path(tmp) / "second"
            merged = baseline()
            merged.insert(0, ET.Comment("Preserve existing settings comments when writing."))
            add_calendar(merged)
            write_package(merged, first)
            write_package(merged, second)
            files = sorted(path.relative_to(first).as_posix() for path in first.rglob("*") if path.is_file())
            self.assertEqual(["package.xml", "settings/BusinessHours.settings"], files)
            for path in files:
                self.assertEqual((first / path).read_bytes(), (second / path).read_bytes())
            manifest = ET.parse(first / "package.xml").getroot()
            self.assertEqual([q("types"), q("version")], [child.tag for child in manifest])
            types = manifest.find(q("types"))
            self.assertEqual([q("members"), q("name")], [child.tag for child in types])
            self.assertEqual("BusinessHours", types.findtext(q("members")))
            self.assertEqual("Settings", types.findtext(q("name")))
            self.assertEqual("67.0", manifest.findtext(q("version")))
            settings = first / "settings/BusinessHours.settings"
            self.assertIn(b"Preserve existing settings comments", settings.read_bytes())
            verify_readback(ET.parse(settings).getroot(), original)
            with self.assertRaises(FileExistsError):
                write_package(merged, first)

    def test_readback_rejects_changes_to_existing_default_and_holidays(self):
        original = baseline()
        for child, field, changed in [
            ("businessHours", "active", "false"),
            ("holidays", "businessHours", "Default"),
        ]:
            with self.subTest(child=child):
                merged = baseline()
                add_calendar(merged)
                merged.find(q(child)).find(q(field)).text = changed
                with self.assertRaisesRegex(ValueError, "differ from the baseline"):
                    verify_readback(merged, original)

    def test_readback_accepts_existing_valid_named_calendar_without_replacing_it(self):
        original = baseline()
        add_calendar(original)
        merged = baseline()
        add_calendar(merged)
        verify_readback(merged, original)


if __name__ == "__main__":
    unittest.main()
