#!/usr/bin/env python3
"""Compare generated Flow changes against an independent baseline producer inventory."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

NS = {"m": "http://soap.sforce.com/2006/04/metadata"}
LEAD = "Lead_WebToLead_AfterInsert"
OPP_INSERT = "Opportunity_After_Insert_Immediate"
OPP_UPDATE = "Opportunity_After_Update_async"
FORM = "Form_AfterInsert"
DAILY_LEAD = "Daily_Lead_Update_Email_Scheduler_p3yatg"
DAILY_OPP = "Daily_Opp_Update_Scheduler"
DISPATCHER = "Vpcs_Referral_Email_Dispatch"
OPPORTUNITY_ACTIONS = {
    "alert_agent", "Alert_Agent_w_Disclosure_Form", "Alert_Customer_Admin_Copy", "alert_Lender",
    "Alert_to_Customer_Admin_Copy", "Alert_to_Customer_Lender_Only_Admin_Copy",
    "Alert_to_Customer_No_Agent_Admin_Copy", "Alert_to_Related_Agent", "Closed_Alert_Customer_Admin_Copy",
    "Paid_To_Related_Agent", "TXN_Closed_Alert_to_Related_Lender", "UC_alert_to_Related_Lender",
    "wAgent_to_Customer_Admin_Copy", "wLender_to_Customer_Admin_Copy",
}
EXPECTED_ACTIONS = {
    LEAD: {
        "Alert_Agent_V2", "Alert_Customer_Admin_Copy", "Alert_Customer_0_0_Admin_Copy",
        "Alert_Customer_Lead_Admin_Copy", "Alert_ISA_Admin_0_0_0", "Alert_Lender", "Welcome_Customer_Admin_Copy",
    },
    OPP_INSERT: OPPORTUNITY_ACTIONS,
    OPP_UPDATE: OPPORTUNITY_ACTIONS,
    "Daily_Opportunity_Open": {"Closing_Disc_Reminder_to_Agent", "Daily_Alert"},
    FORM: {"ClosingInfo_Form_Alert", "Closing_Disclosure_Alert"},
    "Form_Lead_Update_subflow": {"Send_Admin_Alert_Email", "Send_KNAPPTECH_admin_alert"},
    "Form_Opportunity_Update_subflow": {"Send_Admin_Alert_Email", "Send_KNAPPTECH_admin_alert"},
    "SUB_Send_Lead_Status_Specific_Email_Alert": {"Send_Lead_Accepted_Alert"},
    "sub_Opportunity_TXN_Closed_Send_Alert_to_Admin": {"Send_Email_No_Attachments", "Send_Email_w_Attachments"},
    DAILY_LEAD: {"Send_Agent_Lead_Status_Update_Email"},
    DAILY_OPP: {"Send_Opp_Update_Email"},
}


def find_text(xml, path):
    return xml.findtext(path, namespaces=NS)


def named(xml, kind, name):
    return next(node for node in xml.findall(f"m:{kind}", NS) if find_text(node, "m:name") == name)


def params(action):
    return {
        find_text(param, "m:name"): param.find("m:value", NS)
        for param in action.findall("m:inputParameters", NS)
    }


def projection(node):
    if node is None:
        return None
    return node.tag.split("}")[-1], tuple(node.attrib.items()), (node.text or "").strip(), tuple(
        projection(child) for child in node
    )


class ProducerFlowTest(unittest.TestCase):
    baseline: Path

    @classmethod
    def setUpClass(cls):
        temporary = TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.output = Path(temporary.name) / "metadata"
        subprocess.run([
            sys.executable, str(Path(__file__).with_name("generate-producer-flows.py")),
            "--baseline", str(cls.baseline), "--output", str(cls.output),
        ], check=True)

    def flow(self, name, original=False):
        location = self.baseline if original else self.output
        postfix = ".flow" if original else ".flow-meta.xml"
        return ET.parse(location / "flows" / f"{name}{postfix}").getroot()

    def test_complete_inventory_has_connected_graphs_and_unchanged_schedule(self):
        entries = json.loads((self.output.parent / "producer-manifest.json").read_text())
        actual = {}
        for flow, node, _ in entries:
            self.assertNotIn(node, actual.setdefault(flow, set()))
            actual[flow].add(node)
        self.assertEqual(actual, EXPECTED_ACTIONS)
        actual_files = {path.name.removesuffix(".flow-meta.xml") for path in (self.output / "flows").glob("*.xml")}
        self.assertEqual(actual_files, set(EXPECTED_ACTIONS) | {DISPATCHER})
        for name in actual_files:
            with self.subTest(flow=name):
                changed = self.flow(name)
                names = [find_text(node, "m:name") for node in changed]
                names = [name for name in names if name]
                self.assertEqual(len(names), len(set(names)), "duplicate Flow element IDs")
                targets = {target.text for target in changed.findall(".//m:targetReference", NS)}
                self.assertTrue(targets.issubset(names), f"missing connectors: {sorted(targets.difference(names))}")
                self.assert_valid_output_references(changed)
                if name != DISPATCHER:
                    original = self.flow(name, original=True)
                    for section in ["start", "status", "recordCreates", "recordDeletes"]:
                        self.assertEqual(
                            [projection(node) for node in original.findall(f"m:{section}", NS)],
                            [projection(node) for node in changed.findall(f"m:{section}", NS)],
                            f"changed {section} from original Flow",
                        )

    def test_dispatcher_native_actions_require_one_use_queue_context(self):
        flow = self.flow(DISPATCHER)
        guard_name = "Consume_Dispatch_Capability"
        decision_name = "Check_Dispatch_Capability"
        self.assertEqual(guard_name, find_text(flow, "m:start/m:connector/m:targetReference"))
        guard = named(flow, "actionCalls", guard_name)
        self.assertEqual("VpcsNotificationEmailGate", find_text(guard, "m:actionName"))
        self.assertEqual("apex", find_text(guard, "m:actionType"))
        self.assertEqual("CurrentTransaction", find_text(guard, "m:flowTransactionModel"))
        self.assertEqual("true", find_text(guard, "m:storeOutputAutomatically"))
        self.assertEqual(decision_name, find_text(guard, "m:connector/m:targetReference"))
        inputs = {key: find_text(value, "m:elementReference") for key, value in params(guard).items()}
        self.assertEqual({name: name for name in (
            "dispatchCapability", "deliveryId", "actionName", "recordId", "relatedRecordId",
        )}, inputs)
        self.assertTrue(all(find_text(named(flow, "variables", name), "m:isInput") == "true" for name in inputs))
        decision = named(flow, "decisions", decision_name)
        self.assertIsNone(decision.find("m:defaultConnector", NS))
        branches = {
            find_text(rule, "m:conditions/m:leftValueReference"): (
                find_text(rule, "m:conditions/m:rightValue/m:booleanValue"),
                find_text(rule, "m:connector/m:targetReference"),
            ) for rule in decision.findall("m:rules", NS)
        }
        self.assertEqual({
            f"{guard_name}.allowed": ("true", "Choose_Action"),
            f"{guard_name}.deferred": ("true", "Handoff_Deferred"),
        }, branches)
        defer = named(flow, "assignments", "Handoff_Deferred")
        self.assertIsNone(defer.find("m:connector", NS))
        self.assertEqual("deferred", find_text(defer, "m:assignmentItems/m:assignToReference"))
        self.assertEqual("true", find_text(defer, "m:assignmentItems/m:value/m:booleanValue"))
        self.assertEqual("true", find_text(named(flow, "variables", "deferred"), "m:isOutput"))
        self.assertEqual("Boolean", find_text(named(flow, "variables", "deferred"), "m:dataType"))
        native_actions = {find_text(action, "m:name") for action in flow.findall("m:actionCalls", NS)
                          if find_text(action, "m:actionType") in {"emailAlert", "emailSimple"}}
        self.assertTrue(native_actions)
        for element in flow:
            edges = {edge.text for edge in element.findall(".//m:targetReference", NS)}
            if edges.intersection(native_actions):
                self.assertEqual("Choose_Action", find_text(element, "m:name"))
                self.assertEqual(native_actions, edges)
            if "Choose_Action" in edges:
                self.assertEqual(decision_name, find_text(element, "m:name"))

    def test_legacy_and_queued_edges_preserve_the_original_continuation(self):
        for name, actions in EXPECTED_ACTIONS.items():
            original, changed = self.flow(name, original=True), self.flow(name)
            for action in actions:
                with self.subTest(flow=name, action=action):
                    if name in {DAILY_LEAD, DAILY_OPP}:
                        self.assert_daily_next_contact(original, changed, action)
                        continue
                    elif action.endswith("_Admin_Copy"):
                        # The original complete envelope bypasses the queue when the policy is off.
                        self.assert_customer_split(original, changed, action)
                        continue
                    else:
                        old = named(original, "actionCalls", action)
                        legacy = named(changed, "actionCalls", f"{action}_Legacy")
                        gate = named(changed, "decisions", f"{action}_Queued")
                    expected_target = find_text(old, "m:connector/m:targetReference")
                    expected_goto = find_text(old, "m:connector/m:isGoTo")
                    self.assertEqual(expected_target, find_text(legacy, "m:connector/m:targetReference"))
                    self.assertEqual(expected_target, find_text(gate, "m:defaultConnector/m:targetReference"))
                    self.assertEqual(expected_goto, find_text(gate, "m:defaultConnector/m:isGoTo"))
                    self.assertEqual(f"{action}_Legacy", find_text(gate, "m:rules/m:connector/m:targetReference"))

    def assert_valid_output_references(self, flow):
        resources = {
            find_text(node, "m:name"): node.tag.split("}")[-1]
            for node in flow if find_text(node, "m:name")
        }
        output_kinds = {"actionCalls", "subflows", "recordLookups", "recordCreates", "loops", "variables"}
        references = {"elementReference", "leftValueReference", "inputReference", "collectionReference"}
        for node in flow.iter():
            kind = node.tag.split("}")[-1]
            if kind in references:
                values = [node.text or ""]
            elif kind == "expression":
                values = re.findall(r"\{!([^}]+)\}", node.text or "")
            else:
                continue
            for value in values:
                root, separator, _ = value.partition(".")
                if separator and root in resources:
                    self.assertIn(resources[root], output_kinds, f"{value} uses a resource without outputs")

    def assert_daily_next_contact(self, original, changed, action):
        old = named(original, "subflows", action)
        legacy = named(changed, "subflows", f"{action}_Legacy")
        decision = named(changed, "decisions", action)
        log_name = find_text(old, "m:connector/m:targetReference")
        log = named(changed, "assignments", log_name)
        next_contact = "Set_Next_Contact_Date"
        self.assertEqual(f"{action}_Legacy", find_text(decision, "m:rules/m:connector/m:targetReference"))
        self.assertEqual("false", find_text(decision, "m:rules/m:conditions/m:rightValue/m:booleanValue"))
        self.assertEqual(log_name, find_text(legacy, "m:connector/m:targetReference"))
        self.assertEqual(next_contact, find_text(log, "m:connector/m:targetReference"))
        self.assertEqual(next_contact, find_text(decision, "m:defaultConnector/m:targetReference"))
        self.assertIn(f"{action}_Legacy.VAR_AppLogMessage", {x.text for x in log.findall(".//m:elementReference", NS)})
        native = self.flow(find_text(legacy, "m:flowName"), original=True)
        self.assertEqual("true", find_text(named(native, "variables", "VAR_AppLogMessage"), "m:isOutput"))
        setter = named(changed, "assignments", next_contact)
        self.assertEqual(projection(named(original, "assignments", next_contact)), projection(setter))
        self.assertNotEqual(next_contact, find_text(setter, "m:connector/m:targetReference"))

    def assert_customer_split(self, original, changed, admin_copy_name):
        name = admin_copy_name.removesuffix("_Admin_Copy")
        old = named(original, "actionCalls", name)
        decision = named(changed, "decisions", name)
        legacy = named(changed, "actionCalls", f"{name}_Legacy")
        immediate = named(changed, "actionCalls", f"{name}_Customer_Only")
        queued = named(changed, "actionCalls", admin_copy_name)
        action = find_text(old, "m:actionName")
        obj, alert = action.split(".")
        self.assertEqual(f"{name}_Legacy", find_text(decision, "m:defaultConnector/m:targetReference"))
        self.assertEqual(f"{name}_Customer_Only", find_text(decision, "m:rules/m:connector/m:targetReference"))
        self.assertEqual("and", find_text(decision, "m:rules/m:conditionLogic"))
        criteria = decision.findall("m:rules/m:conditions", NS)
        self.assertEqual([
            ("$CustomMetadata.Vpcs_Referral_Policy__mdt.Default.Enforced__c", "true"),
            ("$Record.RecordType.DeveloperName", "Customer"),
        ], [(find_text(c, "m:leftValueReference"), c.find("m:rightValue", NS)[0].text) for c in criteria])
        self.assertEqual([projection(child) for child in old if child.tag.split("}")[-1] != "name"],
                         [projection(child) for child in legacy if child.tag.split("}")[-1] != "name"])
        self.assertEqual(f"{obj}.VPCS_CustomerOnly_{alert}", find_text(immediate, "m:actionName"))
        self.assertEqual(admin_copy_name, find_text(immediate, "m:connector/m:targetReference"))
        self.assertEqual("VpcsNotificationEmail", find_text(queued, "m:actionName"))
        self.assertEqual(f"{obj}.VPCS_Admin_Copy_{alert}", find_text(params(queued)["actionName"], "m:stringValue"))
        self.assertEqual(projection(old.find("m:connector", NS)), projection(queued.find("m:connector", NS)))
        self.assertFalse(any(find_text(a, "m:actionName") == f"{obj}.VPCS_Admin_Copy_{alert}"
                             for a in changed.findall("m:actionCalls", NS)))

    def test_closing_form_links_opportunity_and_form_and_leaves_lender_onboarding_native(self):
        updated, original = self.flow(FORM), self.flow(FORM, original=True)
        dispatcher = self.flow(DISPATCHER)
        expected_native = {
            "ClosingInfo_Form_Alert": "Form__c.New_Closing_Info_Form_Created_Alert",
            "Closing_Disclosure_Alert": "Form__c.New_Closing_Disclosure_Form_Created_Alert",
        }
        self.assertEqual(projection(named(original, "actionCalls", "send_alert")),
                         projection(named(updated, "actionCalls", "send_alert")))
        for name, native in expected_native.items():
            with self.subTest(form=name):
                guard = named(updated, "decisions", name)
                self.assertEqual(f"{name}_Legacy", find_text(guard, "m:defaultConnector/m:targetReference"))
                self.assertEqual("$Record.Opportunity__c", find_text(guard, "m:rules/m:conditions/m:leftValueReference"))
                self.assertEqual("IsNull", find_text(guard, "m:rules/m:conditions/m:operator"))
                queued = named(updated, "actionCalls", f"{name}_Queue_Attempt")
                inputs = params(queued)
                self.assertEqual("$Record.Opportunity__c", find_text(inputs["recordId"], "m:elementReference"))
                self.assertEqual("$Record.Id", find_text(inputs["relatedRecordId"], "m:elementReference"))
                self.assertEqual(native, find_text(inputs["actionName"], "m:stringValue"))
                native_node = next(a for a in dispatcher.findall("m:actionCalls", NS) if find_text(a, "m:actionName") == native)
                self.assertEqual("relatedRecordId", find_text(params(native_node)["SObjectRowId"], "m:elementReference"))
                self.assertEqual("Handoff_Accepted", find_text(native_node, "m:connector/m:targetReference"))

    def test_regional_simple_email_refreshes_addresses_and_retains_explicit_fallback(self):
        cases = {
            "Form_Lead_Update_subflow": "Send_Admin_Alert_Email",
            "Form_Opportunity_Update_subflow": "Send_Admin_Alert_Email",
            "SUB_Send_Lead_Status_Specific_Email_Alert": "Send_Lead_Accepted_Alert",
        }
        for name, action in cases.items():
            with self.subTest(flow=name):
                source, changed = self.flow(name, original=True), self.flow(name)
                inputs = params(named(changed, "actionCalls", action))
                resolver = params(named(source, "actionCalls", "Resolve_Regional_Admin_Recipients"))
                self.assertNotIn("emailAddresses", inputs)
                self.assertEqual("true", find_text(inputs["resolveRegionalAdmin"], "m:booleanValue"))
                self.assertEqual(projection(resolver.get("operationalCopy")), projection(inputs.get("operationalCopy")))
                self.assertEqual("true", find_text(inputs["useEmailTemplate"], "m:booleanValue"))
                self.assertEqual("VAR_TriggeringForm.Id", find_text(inputs["relatedRecordId"], "m:elementReference"))
                if name.startswith("Form_"):
                    fallback = params(named(changed, "actionCalls", "Send_KNAPPTECH_admin_alert"))
                    old_fallback = params(named(source, "actionCalls", "Send_KNAPPTECH_admin_alert"))
                    self.assertNotIn("resolveRegionalAdmin", fallback)
                    for native, queued in (
                        ("emailAddresses", "emailAddresses"), ("recipientId", "recipientId"),
                        ("ccRecipientAddressList", "ccAddresses"), ("bccRecipientAddressList", "bccAddresses"),
                    ):
                        self.assertEqual(projection(old_fallback.get(native)), projection(fallback.get(queued)))

    def test_customer_and_admin_copy_recipient_sets_preserve_native_template(self):
        for obj, expected_count in (("Lead", 4), ("Opportunity", 7)):
            original = ET.parse(self.baseline / "workflows" / f"{obj}.workflow").getroot()
            changed = ET.parse(self.output / "workflows" / f"{obj}.workflow-meta.xml").getroot()
            changes = {find_text(alert, "m:fullName"): alert for alert in changed.findall("m:alerts", NS)}
            self.assertEqual(expected_count * 2, len(changes))
            self.assertTrue(all(len(name) <= 80 for name in changes))
            for old in original.findall("m:alerts", NS):
                name = find_text(old, "m:fullName")
                self.assertNotIn(name, changes, "Existing alert must retain its complete recipient envelope.")
                if f"VPCS_CustomerOnly_{name}" not in changes:
                    continue
                immediate = changes[f"VPCS_CustomerOnly_{name}"]
                deferred = changes[f"VPCS_Admin_Copy_{name}"]
                with self.subTest(alert=f"{obj}.{name}"):
                    self.assertEqual(
                        [projection(x) for x in old if x.tag.split("}")[-1] not in {"fullName", "ccEmails"}],
                        [projection(x) for x in immediate if x.tag.split("}")[-1] != "fullName"],
                    )
                    self.assertEqual(
                        [projection(x) for x in old if x.tag.split("}")[-1] not in {"fullName", "recipients"}],
                        [projection(x) for x in deferred if x.tag.split("}")[-1] != "fullName"],
                    )

    def test_daily_queue_is_bulk_and_event_time_captures_native_cycle(self):
        for name in (DAILY_LEAD, DAILY_OPP):
            original, changed = self.flow(name, original=True), self.flow(name)
            queue = named(changed, "actionCalls", "Trigger_Send_SMS_Batch_job")
            self.assertEqual(projection(named(original, "actionCalls", "Trigger_Send_SMS_Batch_job")), projection(queue))
            self.assertEqual("VpcsRegionalDailyStatusQueue", find_text(queue, "m:actionName"))
            self.assertEqual(1, len([a for a in changed.findall("m:actionCalls", NS)
                                    if find_text(a, "m:actionName") == "VpcsRegionalDailyStatusQueue"]))
            self.assertFalse([a for a in changed.findall("m:actionCalls", NS)
                              if find_text(a, "m:actionName") == "VpcsNotificationEmail"])
        due = self.flow("Daily_Opportunity_Open")
        for action in ("Closing_Disc_Reminder_to_Agent", "Daily_Alert"):
            inputs = params(named(due, "actionCalls", action))
            key = find_text(inputs["eventKey"], "m:elementReference")
            formula = find_text(named(due, "formulas", key), "m:expression")
            self.assertIn("$Flow.CurrentDate", formula)
            self.assertIn("$Record.Routing_Status_Sequence__c", formula)
            self.assertIn(find_text(inputs["purpose"], "m:stringValue"), formula)
        intake = self.flow(LEAD)
        self.assertEqual("INITIAL_AGENT", find_text(params(named(intake, "actionCalls", "Alert_Agent_V2"))["eventKey"],
                                                   "m:stringValue"))
        legacy_clock = named(intake, "decisions", "Set_Initial_Speed_To_Lead_Reminder_Timestamp")
        self.assertEqual("Alert_Agent_V2.queued", find_text(legacy_clock, "m:rules/m:conditions/m:leftValueReference"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True, type=Path)
    parsed, unittest_args = parser.parse_known_args()
    ProducerFlowTest.baseline = parsed.baseline
    unittest.main(argv=[sys.argv[0], *unittest_args])
