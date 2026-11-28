#!/usr/bin/env python3
"""Generate referral notification Flow changes from a verified per-org metadata retrieval."""

import argparse
import copy
import json
from pathlib import Path
import xml.etree.ElementTree as ET

NAMESPACE = "http://soap.sforce.com/2006/04/metadata"
ET.register_namespace("", NAMESPACE)

LEAD_PARTNER = {
    "New_Lead_Alert_to_Agent_V2": ("AGENT", "INITIAL_AGENT"),
    "New_Lead_Alert_to_Lender": ("LENDER", "INITIAL_LENDER"),
    "New_Lead_Alert_Unassigned_Customer": ("ADMIN", "UNASSIGNED"),
}
LEAD_CUSTOMER = {
    "New_Lead_Alert_to_Customer_w_Assigned_Agent",
    "New_Lead_Alert_to_Customer_WITHOUT_agent",
    "New_Lead_Alert_to_Customer_w_Assigned_Lender",
    "New_Lead_Alert_to_Customer_WITHOUT_Lender",
}
OPP_PARTNER = {
    "Converted_Customer_with_Agent_Alert_to_Agent": "AGENT",
    "Converted_Customer_with_Lender_Alert_to_Lender": "LENDER",
    "Customer_Opp_TXN_Closed_Alert_w_Form_to_Agent": "AGENT",
    "Customer_Opp_Under_Contract_Alert_to_Agent_Assigned": "AGENT",
    "Customer_Opp_Paid_Complete_To_Agent": "AGENT",
    "Customer_Opp_Transaction_Closed_with_Lender_Alert_to_Lender": "LENDER",
    "Customer_Opp_Under_Contract_with_Lender_Alert_to_Lender": "LENDER",
    "Customer_Opp_TXN_Closed_Alert_to_Agent_REMINDER": "AGENT",
    "Customer_Opp_Under_Contract_Alert_to_Agent_REMINDER": "AGENT",
}
OPP_CUSTOMER = {
    "Closed_Won_Paid_Complete_Customer_Opp",
    "Converted_Customer_with_Agent_Alert_to_Customer",
    "Converted_Customer_with_Lender_Alert_to_Customer",
    "Customer_Opp_Under_Contract_Alert_to_Customer",
    "Customer_Opp_Under_Contract_Alert_to_Customer_LENDER_ONLY",
    "Customer_Opp_Transaction_Closed_to_Client_No_agent_Lender_only",
    "Customer_Opp_Transaction_Closed",
}
FORM_ALERTS = {
    "Form__c.New_Closing_Info_Form_Created_Alert": "FORM_CLOSING_INFO",
    "Form__c.New_Closing_Disclosure_Form_Created_Alert": "FORM_CLOSING_DISCLOSURE",
}
SIMPLE_PRODUCERS = {
    "Form_Lead_Update_subflow": ("VAR_TriggeringForm.Lead__c", "FORM_STATUS", "VAR_LeadToUpdate.Status"),
    "Form_Opportunity_Update_subflow": ("VAR_TriggeringForm.Opportunity__c", "FORM_STATUS", "VAR_OppToUpdate.StageName"),
    "SUB_Send_Lead_Status_Specific_Email_Alert": ("VAR_TriggeringForm.Lead__c", "FORM_ACCEPTED", "VPCS_ExpectedStatus"),
    "sub_Opportunity_TXN_Closed_Send_Alert_to_Admin": ("VAR_TriggeringOpportunity.Id", "CLOSED_ADMIN", None),
}
OPP_FLOWS = {"Opportunity_After_Insert_Immediate", "Opportunity_After_Update_async", "Daily_Opportunity_Open"}
DAILY_BULK_SUBFLOWS = {
    "Daily_Lead_Update_Email_Scheduler_p3yatg": "Send_Agent_Lead_Status_Update_Email",
    "Daily_Opp_Update_Scheduler": "Send_Opp_Update_Email",
}
EMAIL_INPUTS = {
    "emailAddresses": "emailAddresses",
    "ccRecipientAddressList": "ccAddresses",
    "bccRecipientAddressList": "bccAddresses",
    "emailTemplateId": "templateId",
    "recipientId": "recipientId",
    "relatedRecordId": "relatedRecordId",
    "emailSubject": "subject",
    "emailBody": "htmlBody",
    "attachmentId": "attachmentId",
    "attachmentIdCollection": "attachmentIds",
    "senderType": "senderType",
    "senderAddress": "senderAddress",
    "useEmailTemplate": "useEmailTemplate",
    "sendRichBody": "sendRichBody",
    "composeEmailContent": "composeEmailContent",
}
BOOLEAN_INPUTS = {"useEmailTemplate", "sendRichBody", "composeEmailContent"}
RESOLVER = "Resolve_Regional_Admin_Recipients"
POLICY_FLAG = "$CustomMetadata.Vpcs_Referral_Policy__mdt.Default.Enforced__c"


def tag(name):
    return f"{{{NAMESPACE}}}{name}"


def value(element, key):
    return element.findtext(tag(key))


def add(element, key, text=None):
    child = ET.SubElement(element, tag(key))
    child.text = text
    return child


def named(root, kind, name):
    for element in root.findall(tag(kind)):
        if value(element, "name") == name:
            return element
    raise ValueError(f"Expected {kind} {name} in the source Flow.")


def node(kind, name, label=None):
    element = ET.Element(tag(kind))
    add(element, "name", name)
    add(element, "label", label or name.replace("_", " "))
    add(element, "locationX", "0")
    add(element, "locationY", "0")
    return element


def link(element, target, kind="connector"):
    add(add(element, kind), "targetReference", target)


def default_link(element, original):
    if original is not None:
        connector = copy.deepcopy(original)
        connector.tag = tag("defaultConnector")
        element.append(connector)


def parameter(element, name, data, form="stringValue", kind="inputParameters"):
    param = add(element, kind)
    add(param, "name", name)
    add(add(param, "value"), form, data)


def input_value(element, name):
    for param in element.findall(tag("inputParameters")):
        if value(param, "name") == name:
            return param.find(tag("value"))
    return None


def copy_parameter(element, name, data):
    param = add(element, "inputParameters")
    add(param, "name", name)
    param.append(copy.deepcopy(data))


def condition(rule, left, operator, right, form):
    test = add(rule, "conditions")
    add(test, "leftValueReference", left)
    add(test, "operator", operator)
    add(add(test, "rightValue"), form, right)


def rule(decision, name, left, operator, right, form, target, label, extra_conditions=()):
    branch = add(decision, "rules")
    add(branch, "name", name)
    add(branch, "conditionLogic", "and")
    condition(branch, left, operator, right, form)
    for criteria in extra_conditions:
        condition(branch, *criteria)
    link(branch, target)
    add(branch, "label", label)


def write(root, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    if root.tag == tag("Flow"):
        root[:] = sorted(root, key=lambda child: child.tag)
    ET.indent(root, space="    ")
    ET.ElementTree(root).write(path, encoding="UTF-8", xml_declaration=True)


def formula(root, name, expression):
    element = add(root, "formulas")
    add(element, "name", name)
    add(element, "dataType", "String")
    add(element, "expression", expression)
    return name


def variable(root, name, *, boolean=False, collection=False, output=False):
    field = add(root, "variables")
    add(field, "name", name)
    add(field, "dataType", "Boolean" if boolean else "String")
    add(field, "isCollection", str(collection).lower())
    add(field, "isInput", str(not output).lower())
    add(field, "isOutput", str(output).lower())


def copy_simple_inputs(root, original, queue, source, related):
    for native, request in EMAIL_INPUTS.items():
        data = input_value(original, native)
        if data is None or not len(data) or (related and request == "relatedRecordId"):
            continue
        if request == "emailAddresses" and value(data, "elementReference") == f"{RESOLVER}.addresses":
            resolver = named(root, "actionCalls", RESOLVER)
            customer = input_value(resolver, "customerId")
            if value(resolver, "actionName") != "VpcsRegionalAdminEmailRecipients" or (
                customer is None or value(customer, "elementReference") != source
            ):
                raise ValueError("Regional admin resolver differs from the queued action source.")
            parameter(queue, "resolveRegionalAdmin", "true", "booleanValue")
            operational_copy = input_value(resolver, "operationalCopy")
            if operational_copy is not None and len(operational_copy):
                copy_parameter(queue, "operationalCopy", operational_copy)
            continue
        data = copy.deepcopy(data)
        if request in BOOLEAN_INPUTS:
            for child in data.findall(tag("stringValue")):
                literal = (child.text or "").lower()
                if literal not in {"true", "false"}:
                    raise ValueError(f"Invalid Boolean value for native email input {native}.")
                child.tag = tag("booleanValue")
                child.text = literal
        copy_parameter(queue, request, data)


def queue_node(
    root, original, source, role, purpose, *, action=None, token=None, token_ref=False, expected=None, related=None,
    simple=False, allow_no_source=False, legacy_fallback=True
):
    name = value(original, "name")
    legacy_name = f"{name}_Legacy"
    queue_name = f"{name}_Queue_Attempt" if allow_no_source else name
    original_connector = original.find(tag("connector"))
    root.remove(original)
    if legacy_fallback:
        old = copy.deepcopy(original)
        old.find(tag("name")).text = legacy_name
        root.append(old)

    queue = node("actionCalls", queue_name)
    add(queue, "actionName", "VpcsNotificationEmail")
    add(queue, "actionType", "apex")
    if legacy_fallback:
        link(queue, f"{name}_Queued")
    elif original_connector is not None:
        queue.append(copy.deepcopy(original_connector))
    fault = original.find(tag("faultConnector"))
    if fault is not None:
        queue.append(copy.deepcopy(fault))
    add(queue, "flowTransactionModel", "CurrentTransaction")
    parameter(queue, "actionName", action or value(original, "actionName"))
    parameter(queue, "recordId", source, "elementReference")
    parameter(queue, "recipientRole", role)
    parameter(queue, "purpose", purpose)
    if token:
        parameter(queue, "eventKey", token, "elementReference" if token_ref else "stringValue")
    if expected:
        parameter(queue, "expectedStatus", expected, "elementReference")
    if related:
        parameter(queue, "relatedRecordId", related, "elementReference")
    if simple:
        copy_simple_inputs(root, original, queue, source, related)
    add(queue, "nameSegment", "VpcsNotificationEmail")
    add(queue, "storeOutputAutomatically", "true")
    root.append(queue)
    if not legacy_fallback:
        return queue

    decision = node("decisions", f"{name}_Queued")
    default_link(decision, original_connector)
    add(decision, "defaultConnectorLabel", "Queued or intentionally suppressed")
    rule(decision, f"Legacy_{name}", f"{queue_name}.queued", "EqualTo", "false",
         "booleanValue", legacy_name, "Policy not enabled or non-Customer")
    root.append(decision)

    if allow_no_source:
        decision = node("decisions", name)
        link(decision, legacy_name, "defaultConnector")
        add(decision, "defaultConnectorLabel", "No related Opportunity")
        rule(decision, f"{name}_Has_Opportunity", source, "IsNull", "false",
             "booleanValue", queue_name, "Related Opportunity exists")
        root.append(decision)
    return queue


def email_alert_aliases(action):
    obj, alert = action.split(".", 1)
    return f"{obj}.VPCS_CustomerOnly_{alert}", f"{obj}.VPCS_Admin_Copy_{alert}"


def split_customer_action(root, original, action, purpose):
    name = value(original, "name")
    legacy_name = f"{name}_Legacy"
    immediate_name = f"{name}_Customer_Only"
    deferred_name = f"{name}_Admin_Copy"
    immediate_alert, deferred_alert = email_alert_aliases(action)
    immediate = copy.deepcopy(original)
    immediate.find(tag("name")).text = immediate_name
    immediate.find(tag("actionName")).text = immediate_alert
    immediate.find(tag("nameSegment")).text = immediate_alert
    connector = immediate.find(tag("connector"))
    if connector is None:
        connector = ET.Element(tag("connector"))
        add(connector, "targetReference")
        following = {tag(key) for key in ("faultConnector", "flowTransactionModel", "inputParameters", "nameSegment")}
        position = next((i for i, element in enumerate(immediate) if element.tag in following), len(immediate))
        immediate.insert(position, connector)
    connector.find(tag("targetReference")).text = deferred_name
    root.append(immediate)

    queued_copy = copy.deepcopy(original)
    queued_copy.find(tag("name")).text = deferred_name
    root.append(queued_copy)
    queue_node(root, queued_copy, "$Record.Id", "ADMIN", purpose, action=deferred_alert, legacy_fallback=False)

    original.find(tag("name")).text = legacy_name
    decision = node("decisions", name)
    link(decision, legacy_name, "defaultConnector")
    add(decision, "defaultConnectorLabel", "Use original customer alert")
    rule(
        decision, f"{name}_Split_Recipients", POLICY_FLAG, "EqualTo", "true", "booleanValue",
        immediate_name, "Send customer alert and queue internal copy",
        extra_conditions=(("$Record.RecordType.DeveloperName", "EqualTo", "Customer", "stringValue"),),
    )
    root.append(decision)
    return deferred_name


def generate_customer_alerts(baseline, output, dispatch):
    for obj, customer_alerts in (("Lead", LEAD_CUSTOMER), ("Opportunity", OPP_CUSTOMER)):
        workflow = ET.parse(baseline / "workflows" / f"{obj}.workflow").getroot()
        updated = ET.Element(tag("Workflow"))
        for alert in workflow.findall(tag("alerts")):
            name = value(alert, "fullName")
            if name not in customer_alerts:
                continue
            immediate_alert, deferred_alert = email_alert_aliases(f"{obj}.{name}")
            immediate = copy.deepcopy(alert)
            immediate.find(tag("fullName")).text = immediate_alert.split(".", 1)[1]
            for cc in immediate.findall(tag("ccEmails")):
                immediate.remove(cc)
            updated.append(immediate)
            deferred = copy.deepcopy(alert)
            deferred.find(tag("fullName")).text = deferred_alert.split(".", 1)[1]
            for recipient in deferred.findall(tag("recipients")):
                deferred.remove(recipient)
            updated.append(deferred)
            dispatch[deferred_alert] = ("emailAlert", "recordId")
        write(updated, output / "workflows" / f"{obj}.workflow-meta.xml")


def convert_producer(root, flow, dispatch):
    changes = []
    for original in list(root.findall(tag("actionCalls"))):
        action = value(original, "actionName")
        name = value(original, "name")
        short = action.split(".")[-1] if action else ""
        if flow == "Lead_WebToLead_AfterInsert" and short in LEAD_PARTNER:
            role, purpose = LEAD_PARTNER[short]
            token = purpose if purpose.startswith("INITIAL") else None
            queue_node(root, original, "$Record.Id", role, purpose, token=token)
            dispatch[action] = ("emailAlert", "recordId")
        elif flow in OPP_FLOWS and short in OPP_PARTNER:
            purpose = f"OPP_ALERT_{short}"
            key = None
            if flow == "Daily_Opportunity_Open":
                key = formula(root, f"{name}_DailyKey",
                              f'"{purpose}:" & TEXT({{!$Record.Routing_Status_Sequence__c}}) & ":" & TEXT({{!$Flow.CurrentDate}})')
            queue_node(root, original, "$Record.Id", OPP_PARTNER[short], purpose, token=key, token_ref=key is not None)
            dispatch[action] = ("emailAlert", "recordId")
        elif (flow == "Lead_WebToLead_AfterInsert" and short in LEAD_CUSTOMER) or (
            flow in OPP_FLOWS and flow != "Daily_Opportunity_Open" and short in OPP_CUSTOMER
        ):
            name = split_customer_action(root, original, action, f"ADMIN_COPY_{short}")
            purpose = "Deferred customer admin copy"
        elif flow == "Form_AfterInsert" and action in FORM_ALERTS:
            purpose = FORM_ALERTS[action]
            queue_node(root, original, "$Record.Opportunity__c", "ADMIN", purpose,
                       related="$Record.Id", allow_no_source=True)
            dispatch[action] = ("emailAlert", "relatedRecordId")
        elif flow in SIMPLE_PRODUCERS and value(original, "actionType") == "emailSimple":
            source, purpose, expected = SIMPLE_PRODUCERS[flow]
            queue_node(root, original, source, "ADMIN", purpose, action="EMAIL_SIMPLE", expected=expected, simple=True)
            dispatch["EMAIL_SIMPLE"] = ("emailSimple", None)
        else:
            continue
        changes.append([flow, name, purpose])

    if flow == "SUB_Send_Lead_Status_Specific_Email_Alert":
        variable(root, "VPCS_ExpectedStatus")
    if flow == "Form_Lead_Update_subflow":
        subflow = named(root, "subflows", "Send_Status_Specific_Email_Alert_Subflow")
        parameter(subflow, "VPCS_ExpectedStatus", "VAR_LeadToUpdate.Status", "elementReference", "inputAssignments")
    if flow == "Lead_WebToLead_AfterInsert":
        name = "Set_Initial_Speed_To_Lead_Reminder_Timestamp"
        legacy = f"{name}_Legacy"
        update = named(root, "recordUpdates", name)
        update.find(tag("name")).text = legacy
        decision = node("decisions", name)
        default_link(decision, update.find(tag("connector")))
        add(decision, "defaultConnectorLabel", "Wait for actual initial handoff")
        rule(decision, "Legacy_Clock", "Alert_Agent_V2.queued", "EqualTo", "false",
             "booleanValue", legacy, "Legacy clock")
        root.append(decision)
    return changes


def convert_daily(root, name):
    subflow = named(root, "subflows", name)
    legacy = f"{name}_Legacy"
    log_name = subflow.findtext(f"{tag('connector')}/{tag('targetReference')}")
    log = named(root, "assignments", log_name)
    next_contact = log.find(tag("connector"))
    if next_contact is None or value(next_contact, "targetReference") != "Set_Next_Contact_Date":
        raise ValueError(f"{name} no longer leads to the next-contact assignment.")
    old_output = f"{name}.VAR_AppLogMessage"
    matching_outputs = [ref for ref in log.iter(tag("elementReference")) if ref.text == old_output]
    if len(matching_outputs) != 1:
        raise ValueError(f"{name} has a different legacy app-log output.")
    matching_outputs[0].text = f"{legacy}.VAR_AppLogMessage"

    subflow.find(tag("name")).text = legacy
    decision = node("decisions", name)
    default_link(decision, next_contact)
    add(decision, "defaultConnectorLabel", "Queue email with the collected records")
    rule(decision, "Legacy_Email", POLICY_FLAG, "EqualTo", "false", "booleanValue", legacy, "Legacy email")
    root.append(decision)


def dispatcher(dispatch, output):
    root = ET.Element(tag("Flow"))
    add(root, "apiVersion", "67.0")
    add(root, "interviewLabel", "Referral Email Dispatch {!$Flow.CurrentDateTime}")
    add(root, "label", "VeteranPCS Referral Email Dispatch")
    add(root, "processType", "AutoLaunchedFlow")

    capability_inputs = ("dispatchCapability", "deliveryId", "actionName", "recordId", "relatedRecordId")
    guard = node("actionCalls", "Consume_Dispatch_Capability")
    add(guard, "actionName", "VpcsNotificationEmailGate")
    add(guard, "actionType", "apex")
    link(guard, "Check_Dispatch_Capability")
    add(guard, "flowTransactionModel", "CurrentTransaction")
    for field in capability_inputs:
        parameter(guard, field, field, "elementReference")
    add(guard, "nameSegment", "VpcsNotificationEmailGate")
    add(guard, "storeOutputAutomatically", "true")
    root.append(guard)

    capability = node("decisions", "Check_Dispatch_Capability")
    add(capability, "defaultConnectorLabel", "No authorized queue claim")
    rule(capability, "Authorized_Claim", "Consume_Dispatch_Capability.allowed", "EqualTo", "true", "booleanValue",
         "Choose_Action", "Authorized queue claim")
    rule(capability, "Deferred_Claim", "Consume_Dispatch_Capability.deferred", "EqualTo", "true", "booleanValue",
         "Handoff_Deferred", "Eligible at a later time")
    root.append(capability)

    decision = node("decisions", "Choose_Action")
    add(decision, "defaultConnectorLabel", "Unknown action is not handed off")
    for index, (name, (kind, source)) in enumerate(sorted(dispatch.items())):
        action_name = f"Send_{index}"
        rule(decision, f"Action_{index}", "actionName", "EqualTo", name, "stringValue", action_name, name)
        action = node("actionCalls", action_name)
        native = name if kind == "emailAlert" else "emailSimple"
        add(action, "actionName", native)
        add(action, "actionType", kind)
        link(action, "Handoff_Accepted")
        add(action, "flowTransactionModel", "CurrentTransaction")
        if kind == "emailAlert":
            parameter(action, "SObjectRowId", source, "elementReference")
        else:
            # Apex normalizes the singular attachment parameter into the committed collection.
            for native_input, field in EMAIL_INPUTS.items():
                if native_input != "attachmentId":
                    parameter(action, native_input, field, "elementReference")
        add(action, "nameSegment", native)
        root.append(action)
    root.append(decision)
    for name, output_flag in (("Handoff_Accepted", "handedOff"), ("Handoff_Deferred", "deferred")):
        assignment = node("assignments", name)
        item = add(assignment, "assignmentItems")
        add(item, "assignToReference", output_flag)
        add(item, "operator", "Assign")
        add(add(item, "value"), "booleanValue", "true")
        root.append(assignment)
    start = add(root, "start")
    add(start, "locationX", "0")
    add(start, "locationY", "0")
    link(start, "Consume_Dispatch_Capability")
    add(root, "status", "Active")
    output_flags = ("handedOff", "captured", "deferred")
    for field in dict.fromkeys((*capability_inputs, *EMAIL_INPUTS.values(), *output_flags)):
        if field != "attachmentId":
            output_field = field in output_flags
            variable(root, field, boolean=output_field or field in BOOLEAN_INPUTS,
                     collection=field == "attachmentIds", output=output_field)
    write(root, output / "flows" / "Vpcs_Referral_Email_Dispatch.flow-meta.xml")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    baseline, output = args.baseline, args.output
    dispatch = {}
    ledger = []
    generate_customer_alerts(baseline, output, dispatch)
    flow_names = (
        "Lead_WebToLead_AfterInsert", "Opportunity_After_Insert_Immediate", "Opportunity_After_Update_async",
        "Daily_Opportunity_Open", "Form_AfterInsert", *SIMPLE_PRODUCERS,
    )
    for flow in flow_names:
        root = ET.parse(baseline / "flows" / f"{flow}.flow").getroot()
        ledger.extend(convert_producer(root, flow, dispatch))
        write(root, output / "flows" / f"{flow}.flow-meta.xml")
    for flow, subflow in DAILY_BULK_SUBFLOWS.items():
        root = ET.parse(baseline / "flows" / f"{flow}.flow").getroot()
        convert_daily(root, subflow)
        write(root, output / "flows" / f"{flow}.flow-meta.xml")
        ledger.append([flow, subflow, "Bulk email after next-date update"])
    dispatcher(dispatch, output)
    (output.parent / "producer-manifest.json").write_text(json.dumps(ledger, indent=2) + "\n")
    print(f"Generated {len(ledger)} notification changes from {baseline}.")


if __name__ == "__main__":
    main()
