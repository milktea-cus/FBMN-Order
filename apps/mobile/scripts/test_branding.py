"""Guard the source overlay against accidentally sharing the wrong channel icon."""
from pathlib import Path
import hashlib
import unittest
import xml.etree.ElementTree as ET

MOBILE = Path(__file__).resolve().parents[1]
SOURCE = MOBILE / "android_source/app/src"
ANDROID = "{http://schemas.android.com/apk/res/android}"


class BrandingTest(unittest.TestCase):
    def test_channel_assets_match_native_icons(self):
        expected = '4846149a3796c95c85462d5882764db143cd1331'
        for channel in ('customer', 'admin'):
            with self.subTest(channel=channel):
                asset = (MOBILE / f"assets/branding/{channel}.webp").read_bytes()
                self.assertEqual(asset[:4], b"RIFF")
                self.assertEqual(asset[8:12], b"WEBP")
                self.assertEqual(hashlib.sha1(b"blob " + str(len(asset)).encode() + b"\0" + asset).hexdigest(), expected)
                self.assertEqual(asset[12:16], b"VP8X")
                self.assertTrue(asset[20] & 0x10)
                self.assertEqual(asset, (MOBILE / "assets/branding/fbmn-transparent-logo.webp").read_bytes())
                resources = SOURCE / channel / "res"
                self.assertEqual(asset, (resources / "drawable-nodpi/tando_brand.webp").read_bytes())
                icon = (resources / "mipmap-nodpi/tando_launcher.webp").read_bytes()
                self.assertEqual(hashlib.sha1(b"blob " + str(len(icon)).encode() + b"\0" + icon).hexdigest(), "153063b25e40386e39d1997efefe1ea8d8315fc9")
                self.assertEqual(icon[12:16], b"VP8X")
                self.assertTrue(icon[20] & 0x10)
                self.assertEqual(int.from_bytes(icon[24:27], "little") + 1, 96)
                self.assertEqual(int.from_bytes(icon[27:30], "little") + 1, 96)
                self.assertEqual(icon, (resources / "drawable-nodpi/fbmn_launcher_foreground.webp").read_bytes())
                self.assertIn(f"assets/branding/{channel}.webp", (MOBILE / "pubspec.yaml").read_text())

    def test_isolated_qa_copies_brand_assets(self):
        script = (MOBILE / "scripts/build_offline_qa.sh").read_text()
        self.assertIn('cp -R lib qa assets android_source pubspec.yaml pubspec.lock', script)

    def test_qa_visible_brand_is_fbmn(self):
        demo = (MOBILE / "qa/demo.dart").read_text(encoding="utf-8")
        for expected in ("qa@fbmn.invalid", "FBMNQA123", "Cửa hàng mẫu FBMN"):
            self.assertIn(expected, demo)
        for stale in ("qa@tando.invalid", "TandoQA123", "Tân Đô"):
            self.assertNotIn(stale, demo)
        script = (MOBILE / "scripts/build_offline_qa.sh").read_text()
        self.assertIn("fbmn-$flavor-qa.apk", script)
        self.assertNotIn("tando-$flavor-qa.apk", script)
        ci = (MOBILE.parents[1] / ".github/workflows/ci.yml").read_text()
        self.assertIn("name: fbmn-" + "$" + "{{ matrix.flavor }}-offline-qa", ci)
        self.assertNotIn("name: tando-" + "$" + "{{ matrix.flavor }}-offline-qa", ci)

    def test_launcher_and_splash_use_flavor_resource(self):
        main = SOURCE / "main"
        manifest = ET.parse(main / "AndroidManifest.xml").getroot().find("application")
        self.assertEqual(manifest.get(ANDROID + "icon"), "@mipmap/tando_launcher")
        self.assertEqual(manifest.get(ANDROID + "roundIcon"), "@mipmap/tando_launcher")
        res = main / "res"
        adaptive = ET.parse(res / "mipmap-anydpi-v26/tando_launcher.xml").getroot()
        self.assertEqual(adaptive.find("foreground/inset").get(ANDROID + "drawable"),
                         "@drawable/fbmn_launcher_foreground")
        for folder in ("drawable", "drawable-v21"):
            splash = ET.parse(res / folder / "launch_background.xml").getroot()
            self.assertIn("@drawable/tando_brand", [item.get(ANDROID + "drawable") for item in splash])
        for folder in ("values-v31", "values-night-v31"):
            styles = ET.parse(res / folder / "styles.xml").getroot()
            icon = styles.find("style/item[@name='android:windowSplashScreenAnimatedIcon']")
            self.assertEqual(icon.text, "@mipmap/tando_launcher")


if __name__ == "__main__":
    unittest.main()
