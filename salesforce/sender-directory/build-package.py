"""Build a scoped MDAPI update from the target org's retrieved OpenPhoneClient body."""
import argparse
import hashlib
import json
from pathlib import Path
from shutil import copyfile
from xml.etree import ElementTree as ET

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("tooling_export", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
records = json.loads(args.tooling_export.read_text())["result"]["records"]
record, = [row for row in records if row["Name"] == "OpenPhoneClient"]
client = record["Body"].replace("\r\n", "\n")
def replace_method(body, signature, checksum, new_method):
    start = body.index("   " + signature)
    end = body.index("\n   }", start) + 5
    if hashlib.sha256(body[start:end].encode()).hexdigest() != checksum:
        raise ValueError(f"{signature} changed. Review the live body before packaging.")
    return body[:start] + new_method + body[end:]


client = replace_method(client, "public void PopulateRegisteredNumbers() {",
    "86bf1444e99698769d1857c4bbfd952c0639d97efe73f80aeb705cb0dd7dd2e4", """   public void PopulateRegisteredNumbers() {
      VpcsSenderDirectory.reconcile(GetPhoneNumbers());
   }""")
client = replace_method(client, "public static String GetPhoneByEmail(String UserEmail){",
    "a76ab40ce0b959c21afcf3aa587fa31dc11ed7321ccdf5f88be64480172317dd", """   public static String GetPhoneByEmail(String UserEmail) {
      if (String.isBlank(UserEmail)) return null;
      List<OpenPhone_RegisteredNumbers__c> rows = [
          SELECT PhoneNumber__c FROM OpenPhone_RegisteredNumbers__c WHERE UserEmail__c = :UserEmail
          ORDER BY Provider_Membership_Key__c ASC NULLS LAST, PhoneNumber__c, Id LIMIT 1
      ];
      return rows.isEmpty() ? null : rows[0].PhoneNumber__c;
   }""")
client = replace_method(client, "public static String GetDefaultSender() {",
    "120140a522c1b9161cc61c1878651ee64d69905c42840e8416aa1491f63ed120", """   public static String GetDefaultSender() {
      List<OpenPhone_RegisteredNumbers__c> rows = [
          SELECT PhoneNumber__c FROM OpenPhone_RegisteredNumbers__c WHERE Name = 'VeteranPCS' LIMIT 1
      ];
      if (rows.isEmpty() || String.isBlank(rows[0].PhoneNumber__c))
          throw new CalloutException('Default sender is unavailable. Reconcile the sender directory.');
      return rows[0].PhoneNumber__c;
   }""")
classes = args.output / "classes"
classes.mkdir(parents=True, exist_ok=False)
source = Path(__file__).parent / "classes"
for item in source.glob("*.cls*"):
    copyfile(item, classes / item.name)
(classes / "OpenPhoneClient.cls").write_text(client)
objects = args.output / "objects"
objects.mkdir()
object_name = "OpenPhone_RegisteredNumbers__c"
copyfile(Path(__file__).parent / "objects" / (object_name + ".object"), objects / (object_name + ".object"))
meta = ET.Element("ApexClass", xmlns="http://soap.sforce.com/2006/04/metadata")
ET.SubElement(meta, "apiVersion").text = str(float(record["ApiVersion"]))
ET.SubElement(meta, "status").text = "Active"
ET.ElementTree(meta).write(classes / "OpenPhoneClient.cls-meta.xml", encoding="utf-8", xml_declaration=True)
package = ET.Element("Package", xmlns="http://soap.sforce.com/2006/04/metadata")
types = ET.SubElement(package, "types")
for cls in sorted(classes.glob("*.cls")):
    ET.SubElement(types, "members").text = cls.stem
ET.SubElement(types, "name").text = "ApexClass"
field_type = ET.SubElement(package, "types")
for field in ("Provider_Line_Id__c", "Provider_Membership_Key__c"):
    ET.SubElement(field_type, "members").text = f"{object_name}.{field}"
ET.SubElement(field_type, "name").text = "CustomField"
ET.SubElement(package, "version").text = "67.0"
ET.ElementTree(package).write(args.output / "package.xml", encoding="utf-8", xml_declaration=True)
