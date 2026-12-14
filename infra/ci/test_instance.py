import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "infra/instance"))
from manifest import (load_json, validate_instance, validate_platform, validate_pair,
                      match_trusted_target, authorize_instance_issue, authorize_customer_repository)


def fixture(suffix, number):
    return {
        "schemaVersion": 1, "instanceId": "npp-" + suffix, "displayName": "NPP " + suffix,
        "productionEnabled": True,
        "repository": {"fullName": "example/fbmn-" + suffix, "id": number,
                       "ownerId": 301684921, "ownerType": "User", "releaseActorId": 301684921, "issue": number + 1},
        "backend": {"prismaProjectId": "prisma-" + suffix, "prismaServiceId": "api-" + suffix,
                    "apiOrigin": "https://api-" + suffix + ".example.com",
                    "tursoUrl": "libsql://db-" + suffix + ".example.turso.io",
                    "neonAuthUrl": "https://auth-" + suffix + ".example.com/neondb/auth"},
        "cloudflare": {"accountId": "a" * 32, "pagesProject": "pages-" + suffix,
                       "pagesOrigin": "https://pages-" + suffix + ".example.com",
                       "imageWorker": "images-" + suffix, "imageOrigin": "https://images-" + suffix + ".example.com",
                       "imageBucket": "images-" + suffix, "releaseWorker": "apk-" + suffix,
                       "releaseOrigin": "https://apk-" + suffix + ".example.com", "releaseBucket": "apk-" + suffix},
        "admin": {"applicationId": "vn.fbmn.sales." + suffix, "signerSha256": suffix * 64,
                  "firebaseProjectId": "admin-" + suffix, "firebaseAppId": "1:123456:android:" + suffix * 12},
        "connector": {"protocolVersion": 1, "enabled": True, "origin": "https://control.example.com"}
    }


def event(m):
    r = m["repository"]
    env = {"GITHUB_REPOSITORY": r["fullName"], "GITHUB_REPOSITORY_ID": str(r["id"]),
           "GITHUB_REPOSITORY_OWNER_ID": str(r["ownerId"]), "GITHUB_ACTOR_ID": str(r["releaseActorId"]),
           "GITHUB_ACTOR": "owner", "GITHUB_EVENT_NAME": "issue_comment",
           "GITHUB_REF": "refs/heads/main", "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": "a" * 40}
    user = {"id": r["releaseActorId"], "login": "owner", "type": "User"}
    e = {"action": "created", "repository": {"id": r["id"], "full_name": r["fullName"],
         "owner": {"id": r["ownerId"], "type": r["ownerType"]}, "default_branch": "main"},
         "issue": {"number": r["issue"], "state": "open"},
         "comment": {"body": "/deploy production " + env["GITHUB_SHA"], "user": user}, "sender": user}
    return env, e


class InstanceTests(unittest.TestCase):
    def setUp(self):
        self.a, self.b = fixture("a", 101), fixture("b", 102)
        self.platform = load_json(ROOT / "config/platform.json")

    def test_current_manifest_and_blank_template_are_locked(self):
        current = validate_instance(load_json(ROOT / "config/instance.json"), complete=True)
        self.assertFalse(current["productionEnabled"])
        self.assertFalse(current["connector"]["enabled"])
        blank = validate_instance(load_json(ROOT / "config/instance.example.json"))
        self.assertFalse(blank["productionEnabled"])
        with self.assertRaises(ValueError):
            validate_instance(blank, complete=True)
        self.assertFalse(validate_platform(self.platform)["customer"]["playReleaseEnabled"])
        self.assertEqual(self.platform["customer"]["signerSha256"], load_json(ROOT / "infra/apk-release/signing-contract.json")["signerFingerprints"]["customer-app"])
        validate_platform(self.platform, complete=True)
        self.assertNotEqual(self.platform["customer"]["signerSha256"], self.platform["customer"]["uploadSignerSha256"])

    def test_first_npp_public_profile_matches_reviewed_manifest_and_registration(self):
        m = validate_instance(load_json(ROOT / "config/instance.json"), complete=True)
        profile = load_json(ROOT / "backend/instance.public.json")
        registration = load_json(ROOT / "config/first-npp-registration.json")
        self.assertEqual(set(profile), {"schemaVersion", "instanceId", "controlOrigin", "inventory"})
        self.assertEqual(set(registration), {"instanceId", "inventory", "verificationRef", "logoKey", "contact"})
        self.assertEqual(profile["schemaVersion"], 1)
        self.assertEqual(profile["instanceId"], registration["instanceId"])
        self.assertEqual(profile["instanceId"], m["instanceId"])
        self.assertEqual(profile["inventory"], registration["inventory"])
        self.assertEqual(profile["controlOrigin"], m["connector"]["origin"])
        self.assertEqual(profile["controlOrigin"], self.platform["control"]["origin"])
        inv = profile["inventory"]
        for section, mapping in (
            ("repository", {"fullName": "repoFullName", "id": "repoId", "ownerId": "repoOwnerId",
                            "issue": "releaseIssue", "ownerType": "repoOwnerType", "releaseActorId": "releaseActorId"}),
            ("backend", {k: k for k in m["backend"]}),
            ("cloudflare", {k: ("cloudflareAccountId" if k == "accountId" else k) for k in m["cloudflare"]}),
            ("admin", {"applicationId": "adminApplicationId", "signerSha256": "adminSignerSha256",
                       "firebaseProjectId": "firebaseAdminProjectId", "firebaseAppId": "firebaseAdminAppId"}),
        ):
            for field, key in mapping.items():
                self.assertEqual(inv[key], m[section][field], key)
        self.assertEqual(inv["displayName"], m["displayName"])
        self.assertNotEqual(self.platform["customer"]["uploadSignerSha256"], m["admin"]["signerSha256"])
        self.assertEqual(self.platform["customer"]["signerSha256"], load_json(ROOT / "infra/apk-release/signing-contract.json")["signerFingerprints"]["customer-app"])

    def test_two_instances_and_no_cross_target(self):
        validate_pair(self.a, self.b, self.platform)
        for section, field in (("backend", "tursoUrl"), ("backend", "apiOrigin"),
                               ("cloudflare", "imageBucket"), ("admin", "applicationId"),
                               ("admin", "signerSha256"), ("admin", "firebaseProjectId")):
            bad = copy.deepcopy(self.b)
            bad[section][field] = self.a[section][field]
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_pair(self.a, bad, self.platform)
        for field, other in (("apiOrigin", "neonAuthUrl"), ("neonAuthUrl", "apiOrigin")):
            bad = copy.deepcopy(self.b)
            base = self.a["backend"][other].split("/", 3)[:3]
            bad["backend"][field] = "/".join(base) + ("/neondb/auth" if field == "neonAuthUrl" else "")
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_pair(self.a, bad, self.platform)
        env, e = event(self.a)
        self.assertEqual(authorize_instance_issue(self.a, self.a, env, e, "/deploy production"), "a" * 40)
        with self.assertRaises(ValueError):
            authorize_instance_issue(self.b, self.a, env, e, "/deploy production")

    def test_reject_legacy_malformed_and_secret_bearing_values(self):
        for section, field, value in (
            ("repository", "fullName", "doduytan750-arch/tando"),
            ("repository", "id", 1477542537),
            ("repository", "ownerId", 362975011),
            ("backend", "tursoUrl", "libsql://tan-do-tando.aws-ap-southeast-1.turso.io"),
            ("backend", "tursoUrl", "libsql://user:secret@db.example.turso.io"),
            ("backend", "apiOrigin", "https://api.example.com?token=secret"),
            ("backend", "apiOrigin", "https://127.0.0.1"),
            ("backend", "apiOrigin", "HTTPS://api.example.com"),
            ("backend", "tursoUrl", "LIBSQL://db.example.turso.io"),
            ("backend", "apiOrigin", "https://api.example.com:443"),
            ("cloudflare", "accountId", "5ee87140bed4c1c37a2f66dfee6436eb"),
            ("admin", "applicationId", "vn.tando.sales"),
            ("admin", "applicationId", "vn.fbmn.order"),
        ):
            m = copy.deepcopy(self.a)
            m[section][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_instance(m)
        m = copy.deepcopy(self.a)
        m["backend"]["token"] = "not allowed"
        with self.assertRaises(ValueError):
            validate_instance(m)

    def test_owner_issue_sha_and_fresh_main_are_required(self):
        env, e = event(self.a)
        for key, value in (("GITHUB_REPOSITORY_ID", "999"), ("GITHUB_REPOSITORY_OWNER_ID", "999"),
                           ("GITHUB_REF", "refs/heads/pr"), ("GITHUB_RUN_ATTEMPT", "2"),
                           ("GITHUB_ACTOR_ID", "123"), ("GITHUB_HEAD_REF", "fork")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                authorize_instance_issue(self.a, self.a, {**env, key: value}, e, "/deploy production")
        for field, value in (("number", 1), ("state", "closed"), ("pull_request", {})):
            bad = copy.deepcopy(e)
            bad["issue"][field] = value
            with self.assertRaises(ValueError):
                authorize_instance_issue(self.a, self.a, env, bad, "/deploy production")
        with self.assertRaises(ValueError):
            authorize_instance_issue(self.a, self.a, env, e, "/apk publish customer")
        bad = copy.deepcopy(self.a)
        bad["productionEnabled"] = False
        with self.assertRaises(ValueError):
            match_trusted_target(bad, bad, env)

    def test_organization_has_separate_explicit_human_release_actor(self):
        m = copy.deepcopy(self.a)
        m["repository"].update({"ownerType": "Organization", "ownerId": 987654, "releaseActorId": 246810})
        validate_instance(m)
        env, e = event(m)
        self.assertEqual(authorize_instance_issue(m, m, env, e, "/deploy production"), "a" * 40)
        with self.assertRaises(ValueError):
            authorize_instance_issue(m, m, {**env, "GITHUB_ACTOR_ID": "987654"}, e, "/deploy production")
        bad = copy.deepcopy(m)
        bad["repository"]["releaseActorId"] = bad["repository"]["ownerId"]
        with self.assertRaises(ValueError):
            validate_instance(bad)

    def test_customer_only_canonical_repo_and_no_r2(self):
        p = copy.deepcopy(self.platform)
        p["customer"].update({"playReleaseEnabled": True, "signerSha256": "c" * 64, "uploadSignerSha256": "d" * 64,
                              "firebaseProjectId": "customer-shared",
                              "firebaseAppId": "1:123456:android:123456789abc",
                              "resolverOrigin": "https://routes.example.com",
                              "relayOrigin": "https://relay.example.com"})
        p["control"]["origin"] = "https://control.example.com"
        r = p["customer"]["releaseRepository"]
        env = {"GITHUB_REPOSITORY": r["fullName"], "GITHUB_REPOSITORY_ID": str(r["id"]),
               "GITHUB_REPOSITORY_OWNER_ID": str(r["ownerId"]), "GITHUB_ACTOR_ID": str(r["ownerId"]),
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
               "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": "a" * 40}
        authorize_customer_repository(p, p, env)
        with self.assertRaises(ValueError):
            authorize_customer_repository(p, p, {**env, "GITHUB_REPOSITORY_ID": "102"})
        with self.assertRaises(ValueError):
            validate_platform({**p, "customer": {**p["customer"], "distribution": "r2"}})

    def test_legacy_workflows_locked_before_any_credentials(self):
        # Exact allowlist (standard library only): reject added permissions,
        # jobs, expressions, shell commands or unexpected secret references.
        cases = (
            ("api-production.yml", "API", "api", "/deploy production "),
            ("turso-production.yml", "Turso", "database", "/turso inspect "),
            ("apk-release.yml", "Admin R2 APK", "admin", "/apk publish admin "),
            ("customer-web-production.yml", "Customer PWA", "web", "/deploy web production "),
            ("customer-play-production.yml", "shared Customer Play", "customer", None),
        )
        for filename, title, kind, command in cases:
            trigger = (["on:", "  issue_comment:", "    types: [created]"] if command else
                       ["on:", "  workflow_dispatch:", "    inputs:", "      confirm:",
                        "        type: string", "        required: true",
                        "        description: 'PUBLISH-CUSTOMER followed by exact main SHA'"])
            context = "github.ref == 'refs/heads/main' && github.run_attempt == '1'"
            if command:
                condition = (context + " && github.event.issue.pull_request == null && "
                             "github.event.issue.state == 'open' && startsWith(github.event.comment.body, '" + command + "')")
            else:
                condition = (context + " && github.repository_id == '1487165614' && "
                             "github.repository_owner_id == '301684921' && github.actor_id == '301684921'")
            expected = ["name: FBMN " + title + " production preflight",
                "# LOT 01: read-only; no provider credentials or mutation jobs.",
                "# Actual provider verification and production enablement are LOT 05/07.",
                *trigger, "permissions:", "  contents: read", "  actions: read", "  checks: read",
                "  pull-requests: read", "  issues: read", "jobs:", "  gate:",
                "    if: ${{ " + condition + " }}", "    runs-on: ubuntu-latest", "    timeout-minutes: 5",
                "    steps:", "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                "        with:", "          ref: ${{ github.sha }}", "          persist-credentials: false",
                "      - name: Read-only protected policy and reviewed main preflight", "        env:",
                "          GH_TOKEN: ${{ github.token }}",
                "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                "        run: python3 infra/instance/release_policy.py " + kind]
            if kind == "admin":
                # Admin uses the exact owner-authorized production signing
                # workflow, not the legacy preflight-only gate.
                expected = expected[:expected.index("  gate:")]
                expected[:3] = [
                    "name: FBMN Android signing and Admin production release",
                    "# Sales and Customer APKs use isolated signers; Play upload bundles remain private.",
                ]
                expected += [
                    "  check:",
                    "    if: github.ref == 'refs/heads/main' && github.run_attempt == '1' && github.repository_id == '1487165614' && github.repository_owner_id == '301684921' && github.actor_id == '301684921' && github.event.issue.number == 2 && github.event.issue.pull_request == null && github.event.issue.state == 'open' && github.event.comment.body == format('/apk check customer-app {0}', github.sha)",
                    "    runs-on: ubuntu-latest",
                    "    timeout-minutes: 5",
                    "    steps:",
                    "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                    "        with:",
                    "          ref: ${{ github.sha }}",
                    "          persist-credentials: false",
                    "      - name: Verify exact Customer release prerequisites without building or signing",
                    "        env:",
                    "          GH_TOKEN: ${{ github.token }}",
                    "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                    "        run: python3 apps/mobile/scripts/android_release.py check",
                    "  bootstrap:",
                    "    if: github.ref == 'refs/heads/main' && github.run_attempt == '1' && github.repository_id == '1487165614' && github.repository_owner_id == '301684921' && github.actor_id == '301684921' && github.event.issue.number == 2 && github.event.issue.pull_request == null && github.event.issue.state == 'open' && (github.event.comment.body == format('/apk bootstrap admin {0}', github.sha) || github.event.comment.body == format('/apk bootstrap customer-upload {0}', github.sha) || github.event.comment.body == format('/apk bootstrap customer-app {0}', github.sha))",
                    "    environment: fbmn-instance-production",
                    "    concurrency:",
                    "      group: fbmn-order-signer-bootstrap",
                    "      cancel-in-progress: false",
                    "    runs-on: ubuntu-latest",
                    "    timeout-minutes: 10",
                    "    permissions:",
                    "      contents: read",
                    "      actions: read",
                    "      checks: read",
                    "      pull-requests: read",
                    "      issues: read",
                    "      id-token: write",
                    "    steps:",
                    "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                    "        with:",
                    "          ref: ${{ github.sha }}",
                    "          persist-credentials: false",
                    "      - name: Verify protected main policy and bootstrap durable signing identity",
                    "        env:",
                    "          GH_TOKEN: ${{ github.token }}",
                    "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                    "        run: |",
                    "          set -euo pipefail",
                    "          test -x \"$JAVA_HOME_17_X64/bin/keytool\"",
                    "          export JAVA_HOME=\"$JAVA_HOME_17_X64\"",
                    "          export PATH=\"$JAVA_HOME/bin:$PATH\"",
                    "          python3 apps/mobile/scripts/signer_bootstrap.py production",
                    "  build:",
                    "    if: github.ref == 'refs/heads/main' && github.run_attempt == '1' && github.repository_id == '1487165614' && github.repository_owner_id == '301684921' && github.actor_id == '301684921' && github.event.issue.number == 2 && github.event.issue.pull_request == null && github.event.issue.state == 'open' && (github.event.comment.body == format('/apk publish admin {0}', github.sha) || github.event.comment.body == format('/apk prepare admin {0}', github.sha) || github.event.comment.body == format('/apk prepare customer-upload {0}', github.sha) || github.event.comment.body == format('/apk publish customer-app {0}', github.sha))",
                    "    runs-on: ubuntu-latest",
                    "    timeout-minutes: 45",
                    "    permissions:",
                    "      contents: read",
                    "      actions: read",
                    "      checks: read",
                    "      pull-requests: read",
                    "      issues: read",
                    "    steps:",
                    "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                    "        with:",
                    "          ref: ${{ github.sha }}",
                    "          persist-credentials: false",
                    "      - uses: actions/setup-java@cf277c60eb25467037889841efdb72551f06f6c3",
                    "        with:",
                    "          distribution: temurin",
                    "          java-version: '17'",
                    "      - uses: subosito/flutter-action@v2",
                    "        with:",
                    "          flutter-version: '3.35.7'",
                    "          channel: stable",
                    "          cache: true",
                    "      - name: Prepare production Admin scaffold",
                    "        if: \"!startsWith(github.event.comment.body, '/apk prepare customer-upload ') && !startsWith(github.event.comment.body, '/apk publish customer-app ')\"",
                    "        run: bash apps/mobile/scripts/bootstrap_android.sh",
                    "      - name: Prepare shared Customer Play-compatible scaffold",
                    "        if: startsWith(github.event.comment.body, '/apk prepare customer-upload ') || startsWith(github.event.comment.body, '/apk publish customer-app ')",
                    "        run: bash apps/mobile/scripts/bootstrap_android.sh --play",
                    "      - name: Verify exact target and read public Firebase configuration",
                    "        env:",
                    "          GH_TOKEN: ${{ github.token }}",
                    "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                    "        run: python3 apps/mobile/scripts/android_release.py configure",
                    "      - name: Build real unsigned production client",
                    "        working-directory: apps/mobile",
                    "        run: |",
                    "          set -euo pipefail",
                    "          bash scripts/ensure_release_sdk.sh",
                    "          flutter pub get --enforce-lockfile",
                    "          mkdir -p \"$RUNNER_TEMP/fbmn-unsigned\"",
                    "          if [ \"$FBMN_ANDROID_CHANNEL\" = admin ]; then",
                    "            flutter build apk --release --flavor admin -t lib/main_admin.dart --dart-define=FBMN_API_ORIGIN=\"$FBMN_API_ORIGIN\" --dart-define=FBMN_IMAGE_ORIGIN=\"$FBMN_IMAGE_ORIGIN\"",
                    "            cp build/app/outputs/flutter-apk/app-admin-release.apk \"$RUNNER_TEMP/fbmn-unsigned/candidate.apk\"",
                    "          elif [ \"$FBMN_ANDROID_CHANNEL\" = customer-app ]; then",
                    "            code=\"$(sed -n 's/^version: .*+\\([0-9]*\\)$/\\1/p' pubspec.yaml)\"",
                    "            [[ \"$code\" =~ ^[0-9]+$ ]] && [ \"$((code%2))\" = 0 ]",
                    "            flutter build apk --release --flavor customer -t lib/main_customer.dart --build-number \"$code\" --dart-define=TANDO_PLAY_BUILD=true --dart-define=FBMN_RESOLVER_ORIGIN=\"$FBMN_RESOLVER_ORIGIN\" --dart-define=FBMN_LINK_ORIGIN=\"$FBMN_LINK_ORIGIN\"",
                    "            cp build/app/outputs/flutter-apk/app-customer-release.apk \"$RUNNER_TEMP/fbmn-unsigned/candidate.apk\"",
                    "          elif [ \"$FBMN_ANDROID_CHANNEL\" = customer-upload ]; then",
                    "            code=\"$(sed -n 's/^version: .*+\\([0-9]*\\)$/\\1/p' pubspec.yaml)\"",
                    "            [[ \"$code\" =~ ^[0-9]+$ ]] && [ \"$((code%2))\" = 0 ]",
                    "            flutter build appbundle --release --flavor customer -t lib/main_customer.dart --build-number \"$((code+1))\" --dart-define=TANDO_PLAY_BUILD=true --dart-define=FBMN_RESOLVER_ORIGIN=\"$FBMN_RESOLVER_ORIGIN\" --dart-define=FBMN_LINK_ORIGIN=\"$FBMN_LINK_ORIGIN\"",
                    "            cp build/app/outputs/bundle/customerRelease/app-customer-release.aab \"$RUNNER_TEMP/fbmn-unsigned/candidate.aab\"",
                    "          else exit 1",
                    "          fi",
                    "      - name: Retain exact unsigned production candidate",
                    "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
                    "        with:",
                    "          name: fbmn-android-candidate-${{ github.sha }}-1",
                    "          path: ${{ runner.temp }}/fbmn-unsigned/",
                    "          if-no-files-found: error",
                    "          retention-days: 30",
                    "          compression-level: 0",
                    "  sign:",
                    "    needs: build",
                    "    environment: fbmn-instance-production",
                    "    concurrency:",
                    "      group: fbmn-order-signer-bootstrap",
                    "      cancel-in-progress: false",
                    "    runs-on: ubuntu-latest",
                    "    timeout-minutes: 15",
                    "    permissions:",
                    "      contents: read",
                    "      actions: read",
                    "      checks: read",
                    "      pull-requests: read",
                    "      issues: read",
                    "      id-token: write",
                    "    steps:",
                    "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                    "        with:",
                    "          ref: ${{ github.sha }}",
                    "          persist-credentials: false",
                    "      - uses: actions/setup-java@cf277c60eb25467037889841efdb72551f06f6c3",
                    "        with:",
                    "          distribution: temurin",
                    "          java-version: '17'",
                    "      - run: bash apps/mobile/scripts/ensure_release_sdk.sh",
                    "      - if: startsWith(github.event.comment.body, '/apk prepare customer-upload ')",
                    "        run: bash apps/mobile/scripts/ensure_bundletool.sh",
                    "      - name: Sign exact artifact using restored durable key",
                    "        env:",
                    "          GH_TOKEN: ${{ github.token }}",
                    "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                    "        run: python3 apps/mobile/scripts/android_release.py sign",
                    "      - name: Retain signed private handoff",
                    "        if: startsWith(github.event.comment.body, '/apk prepare ')",
                    "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
                    "        with:",
                    "          name: fbmn-signed-${{ github.sha }}-${{ github.run_id }}",
                    "          path: ${{ runner.temp }}/fbmn-signed-output/",
                    "          if-no-files-found: error",
                    "          retention-days: 90",
                    "          compression-level: 0",
                ]
            if kind == "web":
                # Explicitly authorized production-only Order Pages exception.
                expected = [
                    "name: FBMN Customer PWA production",
                    "on:",
                    "  issue_comment:",
                    "    types: [created]",
                    "permissions:",
                    "  contents: read",
                    "  actions: read",
                    "  checks: read",
                    "  pull-requests: read",
                    "  issues: read",
                    "jobs:",
                    "  publish:",
                    "    if: github.ref == 'refs/heads/main' && github.run_attempt == '1' && github.repository_id == '1487165614' && github.repository_owner_id == '301684921' && github.actor_id == '301684921' && github.event.issue.number == 2 && github.event.issue.state == 'open' && github.event.issue.pull_request == null && github.event.comment.body == format('/deploy web production {0}', github.sha)",
                    "    environment: fbmn-instance-production",
                    "    concurrency:",
                    "      group: fbmn-first-schema",
                    "      cancel-in-progress: false",
                    "    runs-on: ubuntu-latest",
                    "    timeout-minutes: 30",
                    "    outputs:",
                    "      smoke: ${{ steps.smoke.outcome }}",
                    "    steps:",
                    "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                    "        with:",
                    "          ref: ${{ github.sha }}",
                    "          fetch-depth: 0",
                    "          persist-credentials: false",
                    "      - name: Verify exact owner, protected Order target and reviewed main",
                    "        env:",
                    "          GH_TOKEN: ${{ github.token }}",
                    "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                    "        run: python3 infra/customer-web/order_pages_policy.py",
                    "      - name: Retrieve and verify exact tested main PWA artifact",
                    "        env:",
                    "          GH_TOKEN: ${{ github.token }}",
                    "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                    "        run: python3 infra/customer-web/order_pages_artifact.py retrieve",
                    "      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
                    "        with:",
                    "          node-version: '22'",
                    "      - name: Install pinned Pages uploader without provider credentials",
                    "        run: npm install --prefix \"$RUNNER_TEMP/fbmn-pages-cli\" --no-save --no-audit --no-fund wrangler@4.169.1",
                    "      - name: Upload versioned package with Pages Functions (production only)",
                    "        id: smoke",
                    "        env:",
                    "          GH_TOKEN: ${{ github.token }}",
                    "          FBMN_POLICY_READ_TOKEN: ${{ secrets.FBMN_POLICY_READ_TOKEN }}",
                    "          CLOUDFLARE_API_TOKEN: ${{ secrets.FBMN_PAGES_API_TOKEN || secrets.CLOUDFLARE_API_TOKEN }}",
                    "          FBMN_ORDER_WEB_PUSH_EDGE_KEY: ${{ secrets.FBMN_ORDER_WEB_PUSH_EDGE_KEY }}",
                    "        run: python3 infra/customer-web/order_pages_release.py",
                    "  publication-proof:",
                    "    needs: publish",
                    "    if: needs.publish.result == 'success' && needs.publish.outputs.smoke == 'success'",
                    "    runs-on: ubuntu-latest",
                    "    timeout-minutes: 2",
                    "    permissions: {}",
                    "    steps:",
                    "      - name: Record actual successful production smoke",
                    "        env:",
                    "          SMOKE_OUTCOME: ${{ needs.publish.outputs.smoke }}",
                    "        run: test \"$SMOKE_OUTCOME\" = success",
                ]
            actual = (ROOT / ".github/workflows" / filename).read_text().splitlines()
            with self.subTest(workflow=filename):
                self.assertEqual(actual, expected)
        for component in ("catalog-images", "apk-release"):
            contract = load_json(ROOT / "infra" / component / "deploy-contract.json")
            self.assertFalse(contract["productionEnabled"])
            self.assertIsNone(contract["accountId"])
            self.assertIsNone(contract["worker"])
            for binding in contract["bindings"]:
                if binding["type"] == "r2_bucket":
                    self.assertIsNone(binding["bucket_name"])
        runtime = (ROOT / "infra/compute/runtime.mjs").read_text()
        self.assertNotIn("createClient(", runtime)
        self.assertIn("production startup locked", runtime)
        for p in ("backend/scripts/turso-production.mjs", "backend/scripts/initial-catalog.mjs",
                  "backend/scripts/catalog-audit.mjs", "apps/mobile/scripts/apk_release.py",
                  "infra/compute/gate.py", "infra/compute/turso_gate.py",
                  "infra/customer-web/production_gate.py", "apps/mobile/scripts/check_release_approval.py"):
            self.assertIn("FBMN legacy production CLI locked", (ROOT / p).read_text(), p)


if __name__ == "__main__":
    unittest.main()
