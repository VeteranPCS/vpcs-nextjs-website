#!/usr/bin/env python3

from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
import xml.etree.ElementTree as ET


MERGER = runpy.run_path(str(Path(__file__).with_name('merge-sandbox-overlays.py')))
q = MERGER['q']


def workflow(*components):
    root = ET.Element(q('Workflow'))
    for tag, name, value in components:
        child = ET.SubElement(root, q(tag))
        ET.SubElement(child, q('fullName')).text = name
        ET.SubElement(child, q('description')).text = value
    return MERGER['xml_bytes'](root)


def package(directory, members, files, version='67.0'):
    directory.mkdir()
    (directory / 'package.xml').write_bytes(MERGER['manifest_bytes'](version, members))
    for path, data in files.items():
        target = directory / path
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_bytes(data)
    return directory


class MergeSandboxOverlaysTest(unittest.TestCase):
    def setUp(self):
        private = TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.directory = Path(private.name)
        self.output = self.directory / 'output'
        self.lead_workflow = 'workflows/Lead.workflow'

    def make_base(self):
        return package(self.directory / 'base', {'Workflow': {'Lead'}, 'WorkflowAlert': {'Lead.Existing'}}, {
            self.lead_workflow: workflow(('alerts', 'Existing', 'Quiet-hours alert'),
                                         ('rules', 'Existing', 'Existing rule')),
        })

    def make_alert_overlay(self, name, value):
        return package(self.directory / 'email', {'WorkflowAlert': {f'Lead.{name}'}}, {
            self.lead_workflow: workflow(('alerts', name, value)),
        })

    def test_preserves_workflow_parent_and_unions_alerts_without_conflating_child_types(self):
        base = self.make_base()
        original = (base / self.lead_workflow).read_bytes()
        sms = package(self.directory / 'sms', {'Flow': {'SmsFlow'}}, {'flows/SmsFlow.flow': b'<Flow/>'})
        email = package(self.directory / 'email', {'WorkflowAlert': {'Lead.Existing', 'Lead.New'}}, {
            self.lead_workflow: workflow(('alerts', 'Existing', 'Quiet-hours alert'),
                                         ('alerts', 'New', 'Tech-only alert')),
        })
        MERGER['assemble'](base, [sms, email], self.output, [])
        version, manifest = MERGER['read_manifest']((self.output / 'package.xml').read_bytes())
        self.assertEqual('67.0', version)
        self.assertEqual({'Workflow': {'Lead'}, 'WorkflowAlert': {'Lead.Existing', 'Lead.New'}, 'Flow': {'SmsFlow'}}, manifest)
        root = ET.parse(self.output / self.lead_workflow).getroot()
        self.assertEqual([(q('alerts'), 'Existing', 'Quiet-hours alert'), (q('alerts'), 'New', 'Tech-only alert'),
                          (q('rules'), 'Existing', 'Existing rule')], [
            (item.tag, item.findtext(q('fullName')), item.findtext(q('description'))) for item in root
        ])
        self.assertEqual(original, (base / self.lead_workflow).read_bytes())
        self.assertEqual(0o700, self.output.stat().st_mode & 0o777)

    def test_rejects_declared_workflow_alert_missing_from_its_input_even_if_the_base_contains_it(self):
        base = self.make_base()
        overlay = package(self.directory / 'email', {'WorkflowAlert': {'Lead.Existing'}}, {
            self.lead_workflow: workflow(('alerts', 'Unexpected', 'Unlisted alert')),
        })
        with self.assertRaisesRegex(ValueError, 'WorkflowAlert member Lead.Existing'):
            MERGER['assemble'](base, [overlay], self.output, [])
        self.assertFalse(self.output.exists())

    def test_rejects_undeclared_workflow_alert_and_rule_in_a_child_only_overlay(self):
        base = self.make_base()
        for unexpected_tag in ('alerts', 'rules'):
            with self.subTest(tag=unexpected_tag):
                overlay = package(self.directory / unexpected_tag, {'WorkflowAlert': {'Lead.New'}}, {
                    self.lead_workflow: workflow(('alerts', 'New', 'Tech-only alert'),
                                                 (unexpected_tag, 'Unlisted', 'Out-of-scope child')),
                })
                with self.assertRaisesRegex(ValueError, 'Undeclared Workflow child Unlisted'):
                    MERGER['assemble'](base, [overlay], self.output, [])
                self.assertFalse(self.output.exists())

    def test_explicit_overlay_workflow_parent_can_include_its_rule(self):
        base = self.make_base()
        overlay = package(self.directory / 'full-parent', {'Workflow': {'Lead'}}, {
            self.lead_workflow: workflow(('rules', 'NewRule', 'Declared through the parent')),
        })
        MERGER['assemble'](base, [overlay], self.output, [])
        merged = ET.parse(self.output / self.lead_workflow).getroot()
        self.assertEqual(['Existing', 'NewRule'], [child.findtext(q('fullName')) for child in merged.findall(q('rules'))])

    def test_rejects_conflicting_workflow_child_without_creating_output(self):
        base = self.make_base()
        email = self.make_alert_overlay('Existing', 'Different alert')
        with self.assertRaisesRegex(ValueError, 'Conflicting Workflow child Existing'):
            MERGER['assemble'](base, [email], self.output, [])
        self.assertFalse(self.output.exists())

    def test_requires_declared_apex_class_metadata(self):
        base = self.make_base()
        sms = package(self.directory / 'sms', {'ApexClass': {'OpenPhoneClient'}}, {'classes/OpenPhoneClient.cls': b'class'})
        with self.assertRaisesRegex(ValueError, r'Missing ApexClass member OpenPhoneClient in classes/OpenPhoneClient.cls-meta.xml'):
            MERGER['assemble'](base, [sms], self.output, [])
        self.assertFalse(self.output.exists())

    def test_allows_explicit_scoped_class_override_and_rejects_unapproved_or_repeated_conflicts(self):
        members = {'ApexClass': {'VpcsRegionalSmsWorker'}}
        cls = 'classes/VpcsRegionalSmsWorker.cls'
        meta = cls + '-meta.xml'
        base = package(self.directory / 'base', members, {cls: b'capture', meta: b'api 67'})
        sms = package(self.directory / 'sms', members, {cls: b'controlled', meta: b'api 67'})
        other = package(self.directory / 'other', members, {cls: b'other', meta: b'api 67'})
        with self.assertRaisesRegex(ValueError, 'Conflicting package file classes/VpcsRegionalSmsWorker.cls'):
            MERGER['assemble'](base, [sms], self.output, [])
        with self.assertRaisesRegex(ValueError, 'Conflicting package file classes/VpcsRegionalSmsWorker.cls'):
            MERGER['assemble'](base, [sms, other], self.output, ['VpcsRegionalSmsWorker'])
        MERGER['assemble'](base, [sms, sms], self.output, ['VpcsRegionalSmsWorker'])
        self.assertEqual(b'controlled', (self.output / cls).read_bytes())
        self.assertEqual(b'api 67', (self.output / meta).read_bytes())
        self.assertEqual(b'capture', (base / cls).read_bytes())

    def test_rejects_api_version_mismatch_and_output_inside_an_input(self):
        base = self.make_base()
        overlay = package(self.directory / 'sms', {'Flow': {'SmsFlow'}}, {'flows/SmsFlow.flow': b'<Flow/>'}, '66.0')
        with self.assertRaisesRegex(ValueError, 'API version mismatch'):
            MERGER['assemble'](base, [overlay], self.output, [])
        self.assertFalse(self.output.exists())
        with self.assertRaisesRegex(ValueError, 'fresh output directory'):
            MERGER['assemble'](base, [overlay], base / 'nested', [])


if __name__ == '__main__':
    unittest.main()
