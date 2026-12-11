#!/usr/bin/env python3
"""POST signed fixture callbacks to two compiled Next builds, with a real local Redis ledger."""
import argparse
import base64
import concurrent.futures
import contextlib
import hashlib
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time

ENDPOINT = "/api/v1/webhooks/quo/receipts"
HOST = "127.0.0.1"
KEY = b"local-receipt-fixture-32-bytes!!"


def request(port, payload, headers, route=ENDPOINT, method="POST"):
    with contextlib.closing(http.client.HTTPConnection(HOST, port, timeout=25)) as conn:
        conn.request(method, route, body=payload, headers=headers)
        res = conn.getresponse()
        res.read()
        return res.status


def temporary_port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return sock.getsockname()[1]


def until(condition):
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(0.05)
    raise RuntimeError("Fixture readiness timeout")


def signed(delivery, message, age=0):
    now = int(time.time())
    payload = json.dumps({"apiVersion": "2026-03-30", "type": "message.delivered",
                          "createdAt": "2026-01-01T00:00:00Z", "data": {
                              "resource": {"direction": "outgoing", "id": message},
                              "context": {"orgId": "ORfixture", "phoneNumberId": "PNfixtureA"}}}).encode()
    stamp = str(now - age)
    digest = hmac.new(KEY, f"{delivery}.{stamp}.".encode() + payload, hashlib.sha256)
    return payload, {"Content-Type": "application/json", "webhook-id": delivery, "webhook-timestamp": stamp,
                     "webhook-signature": "v1," + base64.b64encode(digest.digest()).decode()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--forward", required=True, type=Path)
    parser.add_argument("--rollback", required=True, type=Path)
    args = parser.parse_args()
    builds = [b.resolve() for b in (args.forward, args.rollback)]
    for build in builds:
        stamp = json.loads((build / ".next-mock/vpcs-salesforce-target.json").read_text())
        loaded_env = (".env", ".env.local", ".env.production", ".env.production.local")
        if stamp["profile"] != "mock" or any((build / name).exists() for name in loaded_env):
            parser.error("expected clean mock-profile build without local secrets")
    with tempfile.TemporaryDirectory(prefix="qoreceipt-") as temp, contextlib.ExitStack() as cleanup:
        root = Path(temp).resolve()
        env = {"PATH": os.environ["PATH"], "HOME": temp, "TMPDIR": temp, "CI": "1", "NEXT_TELEMETRY_DISABLED": "1",
               "VPCS_NEXT_DIST_DIR": ".next-mock", "RECEIPT_FIXTURE_DIR": temp,
               "VPCS_SALESFORCE_PROFILE": "production", "VERCEL": "1", "VERCEL_ENV": "production",
               "VERCEL_GIT_COMMIT_REF": "main", "QUO_RECEIPT_ORG_ID": "ORfixture",
               "QUO_RECEIPT_WEBHOOK_KEY": "whsec_" + base64.b64encode(KEY).decode(),
               "QUO_RECEIPT_PHONE_NUMBER_IDS": "PNfixtureA,PNfixtureB", "QUO_RECEIPT_SF_CLIENT_ID": "fixture",
               "QUO_RECEIPT_SF_CLIENT_SECRET": "fixture", "QUO_RECEIPT_SF_USER_ID": "005000000000001AAA",
               "UPSTASH_REDIS_REST_URL": "https://receipt-fixture.invalid", "UPSTASH_REDIS_REST_TOKEN": "fixture"}

        def start(cmd, cwd):
            log = cleanup.enter_context((root / f"log-{len(children)}").open("w+"))
            child = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=log, stderr=log)
            children.append(child)

            def stop():
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            cleanup.callback(stop)
            return child
        children = []
        sock = root / "redis.sock"
        start(["redis-server", "--port", "0", "--unixsocket", str(sock), "--save", "", "--appendonly", "no"], root)
        until(sock.exists)
        ports = []
        guard = Path(__file__).with_name("loopback-services.cjs").resolve()
        for build in builds:
            # Serve the exact build configuration. Only the guarded callback dependency uses the synthetic host markers.
            config = json.loads((build / ".next-mock/required-server-files.json").read_text())["config"]
            env["__NEXT_PRIVATE_STANDALONE_CONFIG"] = json.dumps(config)
            port = temporary_port()
            child = start(["node", "--require", str(guard), "node_modules/next/dist/bin/next", "start", "-H", HOST, "-p", str(port)], build)

            def ready():
                if child.poll() is not None:
                    raise RuntimeError((root / f"log-{len(children)-1}").read_text()[-1400:])
                try:
                    return request(port, b"{}", {}) == 401
                except OSError:
                    return False
            until(ready)
            ports.append(port)
        active = [ports[0]]

        class Handler(BaseHTTPRequestHandler):
            def proxy(self):
                # Model the existing alternate-host POST protection; canonical intake stays open.
                if self.command == "POST" and self.headers.get("Host") != "canonical.test":
                    self.send_error(403)
                    return
                data = self.rfile.read(int(self.headers.get("Content-Length", 0))) or None
                status = request(active[0], data, dict(self.headers), self.path, self.command)
                self.send_response(status)
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_GET = do_POST = proxy

            def log_message(self, *_):
                pass
        server = ThreadingHTTPServer((HOST, 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        cleanup.callback(server.server_close)
        cleanup.callback(server.shutdown)
        results = []

        def check(label, delivery, message, expected, age=0):
            payload, headers = signed(delivery, message, age)
            status = request(server.server_port, payload, dict(headers, Host="canonical.test"))
            if status != expected:
                raise AssertionError(f"{label}: HTTP {status}, expected {expected}")
            results.append({"scenario": label, "status": status})

        if request(server.server_port, b"{}", {"Host": "alternate.test"}) != 403:
            raise AssertionError("Alternate-host receipt POST unexpectedly passed")

        def check_form_routes():
            for route in ("/contact-agent", "/contact-lender"):
                if request(server.server_port, None, {"Host": "canonical.test"}, route, "GET") != 200:
                    raise AssertionError("Canonical form could not be opened")
        check_form_routes()
        forwards = root / "forwards"
        check("forward", "original", "ACfixtureOriginal", 204)
        (root / "pause").touch()
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            in_flight = pool.submit(check, "forward in flight", "pending", "ACfixturePaused", 204)
            try:
                until(lambda: "ACfixturePaused" in forwards.read_text())
                active[0] = ports[1]
                check_form_routes()
                check("rollback rejects concurrent duplicate for retry", "pending", "ACfixturePaused", 503)
            finally:
                (root / "pause").unlink()
            in_flight.result()
        check("rollback acknowledges completed duplicate", "original", "ACfixtureOriginal", 204)
        check("rollback acknowledges in-flight completion", "pending", "ACfixturePaused", 204)
        check("rollback accepts delayed event with fresh delivery signature", "late", "ACfixtureLate", 204)
        check("rollback rejects stale signature", "stale", "ACfixtureLate", 401, age=301)
        (root / "fail").touch()
        check("rollback forwarder unavailable", "retry", "ACfixtureRetry", 503)
        (root / "fail").unlink()
        active[0] = ports[0]
        check_form_routes()
        check("forward recovery", "retry", "ACfixtureRetry", 204)
        check("forward deduplicates recovery", "retry", "ACfixtureRetry", 204)
        check("forward deduplicates rollback receipt", "late", "ACfixtureLate", 204)
        actual = forwards.read_text().splitlines()
        expected = ["ACfixtureOriginal", "ACfixturePaused", "ACfixtureLate", "ACfixtureRetry", "ACfixtureRetry"]
        if actual != expected:
            raise AssertionError("Unexpected forwarded receipt sequence")
        for delivery in ("original", "pending", "late", "retry"):
            key = "vpcs:quo:receipt:v1:" + delivery
            value = subprocess.check_output(["redis-cli", "-s", str(sock), "GET", key], text=True).strip()
            ttl = int(subprocess.check_output(["redis-cli", "-s", str(sock), "TTL", key], text=True))
            if value != "done" or not 100700 <= ttl <= 100800:
                raise AssertionError("Completed-delivery ledger was lost")
        print(json.dumps({"scenarios": results, "canonicalFormPageReads": 6, "alternateHostReceiptDenied": True, "forwardAttempts": len(actual), "completedDistinctReceipts": 4,
                          "realProviderRequests": 0, "realSalesforceRequests": 0}, indent=2))


if __name__ == "__main__":
    main()
