"""Build the one-record Salesforce admission switch. The output is an MDAPI ZIP."""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

RECORD = "Vpcs_Referral_Policy.Rollback_Admission"
HERE = Path(__file__).resolve().parent

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("policy", choices=("forward", "rollback"))
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source = HERE if args.policy == "rollback" else HERE.parent / "metadata"
    files = {
        f"customMetadata/{RECORD}.md": source / "customMetadata" / f"{RECORD}.md-meta.xml",
        "package.xml": HERE / "package.xml",
    }
    with ZipFile(args.output, "x") as archive:
        for name, path in sorted(files.items()):
            info = ZipInfo(name, (2026, 12, 9, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, path.read_bytes())
