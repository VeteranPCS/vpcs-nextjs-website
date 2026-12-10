#!/usr/bin/env python3

from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
import xml.etree.ElementTree as ET


HERE = Path(__file__).resolve().parent
PRODUCTION = HERE.parent / 'metadata'
PREP = runpy.run_path(str(HERE / 'prepare.py'))
EMAIL = runpy.run_path(str(HERE / 'prepare-email.py'))
q = PREP['q']


def retired_baseline(directory):
    classes = directory / 'classes'
    classes.mkdir(parents=True)
    (classes / 'AgentPortalReminderBatch.cls').write_text('''        if (!emails.isEmpty()) {
            WebdevOutboundCapture.Mode outboundMode = WebdevOutboundCapture.messagingMode();
            if (outboundMode == WebdevOutboundCapture.Mode.Production) {
                Messaging.sendEmail(emails, false);
            } else if (outboundMode == WebdevOutboundCapture.Mode.Capture) {
                WebdevOutboundCapture.record(WebdevOutboundCapture.Action.ReminderEmail, emails.size());
            }
        }
''')
    (classes / 'WebdevOutboundCapture.cls').write_text(
        '00Djg000000EK8YEAW VPCS_Webdev_Capture_Run_Id Mode.Capture\n')
    (classes / 'OpenPhoneClient.cls').write_text('''       WebdevOutboundCapture.Mode outboundMode = WebdevOutboundCapture.messagingMode();
       if (outboundMode != WebdevOutboundCapture.Mode.Production) {
          WebdevOutboundCapture.record(WebdevOutboundCapture.Action.SenderRegistry, 0);
       }
       if (outboundMode != WebdevOutboundCapture.Mode.Production) {
          WebdevOutboundCapture.record(WebdevOutboundCapture.Action.Sms, recipientCount);
       }
      resolveSenderPhoneNumber(req);
''')
    (classes / 'OpenPhoneClient.cls-meta.xml').write_text(PREP['APEX_META'])
    return directory


def approval(now):
    run = 'synthetic-hours-review'
    scenario = 'AgentSelectedCO'
    lead_id = '00Q000000000001'
    partner_id = '001000000000001'
    return {'orgId': PREP['WEBDEV'], 'isSandbox': True, 'runId': run,
            'issuedAt': (now - timedelta(minutes=1)).strftime('%Y-%m-%dT%H:%M:%SZ'),
            'expiresAt': (now + timedelta(minutes=10)).strftime('%Y-%m-%dT%H:%M:%SZ'),
            'slots': [{'scenario': scenario, 'lastName': f'{sha256(run.encode()).hexdigest()[:16]}-{scenario}',
                       'submissionId': 'fixture-submission', 'leadId': lead_id, 'partnerId': partner_id,
                       'queueId': 'a00000000000001', 'eventKey': f'{lead_id}:INITIAL_AGENT:{partner_id}'}]}


def email_approval(now):
    source = approval(now)
    run = source['runId']
    partner = '001000000000001'
    source['slots'] = []
    for index, scenario in enumerate(sorted(PREP['SMS_GENERATOR']['SCENARIOS']), 1):
        agent = scenario.startswith('Agent')
        lead = f'00Q{index:012d}'
        source['slots'].append({'deliveryId': f'a00{index:012d}', 'eventId': f'a01{index:012d}',
                                'leadId': lead, 'partnerId': partner, 'scenario': scenario,
                                'submissionId': f'synthetic-{index}',
                                'lastName': f'{sha256(run.encode()).hexdigest()[:16]}-{scenario}',
                                'actionName': 'Lead.New_Lead_Alert_to_Agent_V2' if agent else 'Lead.New_Lead_Alert_to_Lender',
                                'eventKey': f'{lead}:INITIAL_{"AGENT" if agent else "LENDER"}:{partner}'})
    return source


def safe_workflows(baseline):
    root = ET.Element(q('Workflow'))
    for original, _, _ in EMAIL['ALERTS'].values():
        node = ET.SubElement(root, q('alerts'))
        for name, value in (('fullName', original), ('ccEmails', PREP['TECH_EMAIL']), ('description', 'Existing alert'),
                            ('senderType', 'OrgWideEmailAddress'), ('senderAddress', 'admin@veteranpcs.com'),
                            ('template', 'Leads/' + original)):
            ET.SubElement(node, q(name)).text = value
    path = baseline / 'workflows' / 'Lead.workflow'
    path.parent.mkdir()
    PREP['write_xml'](path, root)
    return path


class PrepareTest(unittest.TestCase):
    def test_full_capture_copy_changes_only_the_scoped_components(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = retired_baseline(root / 'baseline')
            output = root / 'capture'
            PREP['prepare_capture'](PRODUCTION, baseline, output)
            originals = {path.relative_to(PRODUCTION): path.read_bytes() for path in PRODUCTION.rglob('*') if path.is_file()}
            candidate = {path.relative_to(output): path.read_bytes() for path in output.rglob('*') if path.is_file()}
            self.assertEqual(set(originals), set(candidate))
            changed = {str(path) for path in originals if originals[path] != candidate[path]}
            expected = {'classes/AgentPortalReminderBatch.cls', 'classes/VpcsNotificationEmail.cls', PREP['POLICY']}
            for template in (HERE / 'email' / 'Leads').iterdir():
                path = 'email/Leads/' + template.name
                expected.add(path)
                self.assertIn('veteranpcs--webdev.sandbox.my.site.com/s/agent-portal', candidate[Path(path)].decode())
                self.assertIn('&amp;assignment={!Lead.Referral_Offer_Link_Revision__c}', candidate[Path(path)].decode())
            for name in PREP['LEGACY_REMINDER_TEST_CLASSES']:
                if (PRODUCTION/'classes'/f'{name}.cls').is_file():
                    expected.add(f'classes/{name}.cls')
            sms_status = 'objects/SMS_Message_Queue__c/fields/Status__c.field-meta.xml'
            expected.add(sms_status)
            values = ET.parse(output / sms_status).findall('.//' + q('value') + '/' + q('fullName'))
            self.assertEqual({'New','Processing','Sent','Error','Retry','Held','Canceled','Captured'}, {v.text for v in values})
            self.assertEqual(expected, changed)
            self.assertIn('WebdevOutboundCapture.Action.ReminderEmail', (output / 'classes/AgentPortalReminderBatch.cls').read_text())
            dispatcher = (output / 'classes/VpcsNotificationEmail.cls').read_text()
            self.assertIn('Governed WebDev email requires verified sandbox capture', dispatcher)
            self.assertIn('if ((simulate || sandboxCapture) && testOutcomes == null)', dispatcher)
            root = ET.parse(output / PREP['POLICY']).getroot()
            fields = {row.findtext(PREP['q']('field')): row.findtext(PREP['q']('value')) for row in root.findall(PREP['q']('values'))}
            self.assertEqual('true', fields['Capture_Clock__c'])
            self.assertEqual('false', fields['Enforced__c'])
            self.assertFalse((output / 'classes/OpenPhoneClient.cls').exists())

    def test_controlled_sms_preserves_working_hours_claim_settlement_and_capture_restore(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = retired_baseline(root / 'baseline')
            overlay, restore = root / 'overlay', root / 'restore'
            PREP['prepare_sms'](overlay, restore, PRODUCTION, baseline, None)
            worker = (overlay / 'classes/VpcsRegionalSmsWorker.cls').read_text()
            self.assertLess(worker.index('windowOpen(calendar, attemptedAt)'), worker.index('WebdevControlledSms.sendOrCapture'))
            self.assertLess(worker.index('WebdevControlledSms.sendOrCapture'), worker.index('Database.update(owned'))
            self.assertLess(worker.index('Database.update(owned'), worker.index('recordHandoffs(accepted'))
            self.assertIn('recordHandoffs(captured, true, warnings)', worker)
            committed = worker.index('changes.addAll(unclaimed);\n        update as system changes;')
            self.assertLess(committed, worker.index('WebdevControlledSms.reserve(ids, jobId);'))
            self.assertIn('WebdevControlledSms.liveFirst(rows)', worker)
            client = (overlay / 'classes/OpenPhoneClient.cls').read_text()
            self.assertIn('WebdevOutboundCapture.Action.SenderRegistry', client)
            self.assertIn('WebdevControlledSms.consumePermit(req, this.namedCredentialName)', client)
            self.assertIn('return null;', (overlay / 'classes/WebdevControlledSmsPolicy.cls').read_text())
            self.assertEqual((baseline / 'classes/OpenPhoneClient.cls').read_bytes(), (restore / 'classes/OpenPhoneClient.cls').read_bytes())
            self.assertEqual((PRODUCTION / 'classes/VpcsRegionalSmsWorker.cls').read_bytes(),
                             (restore / 'classes/VpcsRegionalSmsWorker.cls').read_bytes())
            self.assertFalse((restore / 'objects').exists())

    def test_sms_approval_is_bounded_exactly_to_webdev_and_the_reviewed_event(self):
        validate = PREP['SMS_GENERATOR']['validate']
        now = datetime.now(timezone.utc).replace(microsecond=0)
        data = approval(now)
        self.assertEqual(1, len(validate(data, now)[3]))
        for bad_org in ('00D4x000003yaV2', None):
            altered = {**data, 'orgId': bad_org}
            with self.assertRaisesRegex(ValueError, 'Exact WebDev'):
                validate(altered, now)
        with self.assertRaisesRegex(ValueError, 'current and at most 30'):
            validate(data, now + timedelta(minutes=11))
        with self.assertRaisesRegex(ValueError, 'does not match'):
            validate({**data, 'slots': [{**data['slots'][0], 'eventKey': 'forged:INITIAL_AGENT:001000000000001'}]}, now)

    def test_wrong_identity_and_changed_capture_boundary_fail_closed(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            receipt = root / 'identity.json'
            receipt.write_text(json.dumps({'orgId': PREP['WEBDEV'], 'isSandbox': False}))
            with self.assertRaisesRegex(ValueError, 'exact WebDev'):
                PREP['verify_identity_file'](receipt)
            receipt.write_text(json.dumps({'status': 0, 'result': {'records': [{'Id': PREP['WEBDEV'], 'IsSandbox': True}]}}))
            PREP['verify_identity_file'](receipt)
            baseline = retired_baseline(root / 'baseline')
            (baseline / 'classes/AgentPortalReminderBatch.cls').write_text('Messaging.sendEmail(emails, false);')
            with self.assertRaisesRegex(ValueError, 'expected capture boundary'):
                PREP['prepare_capture'](PRODUCTION, baseline, root / 'capture')
            self.assertFalse((root / 'capture').exists())

    def test_webdev_zero_recipient_split_keeps_only_verified_original(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = retired_baseline(root / 'baseline')
            original = ET.parse(safe_workflows(baseline)).getroot()
            chosen = original.find(q('alerts'))
            name = chosen.findtext(q('fullName'))
            candidate = root / 'capture'
            (candidate / 'workflows').mkdir(parents=True)
            (candidate / 'flows').mkdir()
            target = ET.Element(q('Workflow'))
            clone = ET.SubElement(target, q('alerts'))
            ET.SubElement(clone, q('fullName')).text = 'VPCS_CustomerOnly_' + name
            PREP['write_xml'](candidate / 'workflows' / 'Lead.workflow-meta.xml', target)
            flow = ET.Element(q('Flow'))
            action = ET.SubElement(flow, q('actionCalls'))
            action_name = 'Lead.VPCS_CustomerOnly_' + name
            for key, value in (('actionName', action_name), ('nameSegment', action_name), ('actionType', 'emailAlert')):
                ET.SubElement(action, q(key)).text = value
            path = candidate / 'flows' / 'test.flow-meta.xml'
            PREP['write_xml'](path, flow)
            self.assertEqual(1, PREP['preserve_contained_customer_alerts'](candidate, baseline))
            self.assertEqual('Lead.'+name, ET.parse(path).getroot().find(q('actionCalls')).findtext(q('actionName')))
            self.assertEqual([], ET.parse(candidate / 'workflows' / 'Lead.workflow-meta.xml').getroot().findall(q('alerts')))

    def test_only_four_exact_native_email_slots_are_serialized(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        data = email_approval(now)
        self.assertEqual(4, len(EMAIL['validate'](data, now)[3]))
        for fields, problem in (({'orgId': '00D4x000003yaV2'}, 'only for exact WebDev'),
                                ({'slots': data['slots'][:3]}, 'four exact email slots'),
                                ({'slots': [data['slots'][0]] * 4}, 'distinct')):
            with self.assertRaisesRegex(ValueError, problem):
                EMAIL['validate']({**data, **fields}, now)
        with self.assertRaisesRegex(ValueError, 'must be current'):
            EMAIL['validate'](data, now + timedelta(minutes=11))
        forged = [{**data['slots'][0], 'eventKey': '00Q000000000007:INITIAL_AGENT:001000000000001'}, *data['slots'][1:]]
        with self.assertRaisesRegex(ValueError, 'does not match the exact Lead/action'):
            EMAIL['validate']({**data, 'slots': forged}, now)

    def test_email_overlay_uses_scoped_workflow_alerts_and_no_dynamic_recipients(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = retired_baseline(root / 'baseline')
            raw = safe_workflows(baseline)
            capture = root / 'capture'
            PREP['prepare_capture'](PRODUCTION, baseline, capture)
            output, restore = root / 'controlled', root / 'restore'
            EMAIL['prepare'](capture, baseline, output, restore)
            manifest = ET.parse(output/'package.xml').getroot()
            types = {node.findtext(q('name')): [item.text for item in node.findall(q('members'))]
                     for node in manifest.findall(q('types'))}
            self.assertEqual({'ApexClass','Flow','WorkflowAlert'}, set(types))
            self.assertEqual(4, len(types['WorkflowAlert']))
            alerts = ET.parse(output/'workflows'/'Lead.workflow').getroot().findall(q('alerts'))
            self.assertEqual(4, len(alerts))
            for item in alerts:
                self.assertFalse(item.findall(q('recipients')))
                self.assertEqual([PREP['TECH_EMAIL']], [value.text for value in item.findall(q('ccEmails'))])
            flow = ET.parse(output/'flows'/f'{EMAIL["DISPATCH_FLOW"]}.flow').getroot()
            self.assertEqual('Consume_Permit', flow.find(q('start')).find(q('connector')).findtext(q('targetReference')))
            self.assertEqual(4, len(flow.find(q('decisions')).findall(q('rules'))))
            for rule in flow.find(q('decisions')).findall(q('rules')):
                self.assertIn('Consume_Permit.allowed', [item.text for item in rule.iter(q('leftValueReference'))])
            self.assertIn('return null;', (output/'classes'/'WebdevWorkingHoursEmailPolicy.cls').read_text())
            original = capture/'classes'/'VpcsNotificationEmail.cls'
            self.assertEqual(original.read_bytes(), (restore/'classes'/'VpcsNotificationEmail.cls').read_bytes())
            contaminated = ET.parse(raw).getroot()
            attacker = ET.SubElement(contaminated.find(q('alerts')), q('ccEmails'))
            attacker.text = 'other@example.test'
            PREP['write_xml'](raw, contaminated)
            with self.assertRaisesRegex(ValueError, 'is not Tech-only'):
                EMAIL['clone_workflows'](baseline, root/'unsafe')


if __name__ == '__main__':
    unittest.main()
