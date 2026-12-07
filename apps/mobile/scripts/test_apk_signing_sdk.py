"""Real Android SDK signing regression; no production key, network or Worker."""
import os
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import apk_release as release


class SignerOutputTests(unittest.TestCase):
    def test_exact_pinned_certificate_output(self):
        good = "Number of signers: 1\nSigner #1 certificate SHA-256 digest: " + "A"*64 + "\n"
        self.assertEqual(release.verified_signer(good), "a"*64)
        for output in (
            good.replace("Number of signers: 1", "Number of signers: 2"),
            good.replace("Signer #1", "V3.0 Signer:"),
            good.replace("Signer #1 certificate", "Signer #1 public key"),
            good + "Signer #2 certificate SHA-256 digest: " + "b"*64 + "\n",
            good.replace("Signer #1", "Signer #2"),
            ""):
            with self.subTest(output=output), self.assertRaises(RuntimeError):
                release.verified_signer(output)

    def test_selects_pinned_sdk_even_if_newer_exists(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            for version in ("36.0.0", "37.0.0"):
                tools = root / "build-tools" / version
                tools.mkdir(parents=True)
                for name in ("apksigner", "aapt", "zipalign"):
                    (tools / name).touch()
            with patch.dict(os.environ, {"ANDROID_HOME": d}):
                self.assertEqual(release.build_tools().name, "36.0.0")
                (root / "build-tools/36.0.0/apksigner").unlink()
                with self.assertRaisesRegex(RuntimeError, "pinned Android build tools missing"):
                    release.build_tools()


@unittest.skipUnless(os.environ.get("TANDO_TEST_ANDROID_SIGNING") == "1",
                     "real SDK regression runs in release-infra CI")
class RealAndroidSdkTests(unittest.TestCase):
    def test_same_certificate_passes_wrong_key_fails_and_resigning_is_verified(self):
        tools = release.build_tools()
        self.assertEqual(tools.name, "36.0.0")
        android_jar = pathlib.Path(os.environ["ANDROID_HOME"]) / "platforms/android-36/android.jar"
        self.assertTrue(android_jar.is_file())
        with tempfile.TemporaryDirectory(prefix="tando-sdk-sign-test-") as tmp:
            root = pathlib.Path(tmp)
            manifest = root / "AndroidManifest.xml"
            manifest.write_text(
                '<manifest xmlns:android="http://schemas.android.com/apk/res/android" '
                'package="vn.tando.order" android:versionCode="1" android:versionName="1.0.0">'
                '<uses-sdk android:minSdkVersion="23" android:targetSdkVersion="36"/>'
                '<application android:label="Synthetic CI fixture" android:hasCode="false" '
                'android:debuggable="false"/></manifest>', encoding="utf-8")
            unsigned, aligned = root / "unsigned.apk", root / "aligned.apk"
            subprocess.run([str(tools/"aapt"), "package", "-f", "-M", str(manifest),
                            "-I", str(android_jar), "-F", str(unsigned)], check=True)
            subprocess.run([str(tools/"zipalign"), "-f", "4", str(unsigned), str(aligned)], check=True)
            password = "synthetic-ci-not-production"
            identities = []
            for label in ("wrong", "durable"):
                d = root / label
                d.mkdir()
                key = d / "key.p12"
                subprocess.run(["keytool", "-genkeypair", "-alias", "tando", "-keyalg", "RSA",
                                "-keysize", "2048", "-validity", "2", "-dname", "CN=CI-"+label,
                                "-keystore", str(key), "-storetype", "PKCS12",
                                "-storepass:env", "TANDO_TEST_PASSWORD"],
                               env={**os.environ, "TANDO_TEST_PASSWORD": password},
                               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                identities.append((d, key, release.fingerprint(key, password)))
            wrong_dir, wrong_key, wrong_sha = identities[0]
            correct_dir, correct_key, correct_sha = identities[1]
            self.assertNotEqual(wrong_sha, correct_sha)
            initial = release.sign_with_durable_key(aligned, wrong_key, password, wrong_dir)
            release.verify_apk(initial, "customer", "1.0.0", 1, wrong_sha)
            with self.assertRaisesRegex(RuntimeError, "^APK signer mismatch$"):
                release.verify_apk(initial, "customer", "1.0.0", 1, correct_sha)
            final = release.sign_with_durable_key(initial, correct_key, password, correct_dir)
            release.verify_apk(final, "customer", "1.0.0", 1, correct_sha)
            with self.assertRaisesRegex(RuntimeError, "^APK signer mismatch$"):
                release.verify_apk(final, "customer", "1.0.0", 1, wrong_sha)
            with self.assertRaisesRegex(RuntimeError, "^APK package/version mismatch$"):
                release.verify_apk(final, "admin", "1.0.0", 1, correct_sha)
            print("Real SDK 36.0.0 APK sign / verify / wrong signer / re-sign regression passed")
