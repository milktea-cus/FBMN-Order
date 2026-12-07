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
        expected = {
            "customer": "3809d06ca90f0684c1bdf0e94f1c98cfbee30c5fe9f48932062b2d7b143f28dd",
            "admin": "55ce455bd0d088c68d40f6a18095b4158bcb3ccfc1f311e97ff65a1aa2fb374f",
        }
        for channel, digest in expected.items():
            with self.subTest(channel=channel):
                asset = (MOBILE / f"assets/branding/{channel}.webp").read_bytes()
                self.assertEqual(asset[:4], b"RIFF")
                self.assertEqual(asset[8:12], b"WEBP")
                self.assertEqual(hashlib.sha256(asset).hexdigest(), digest)
                resources = SOURCE / channel / "res"
                self.assertEqual(asset, (resources / "drawable-nodpi/tando_brand.webp").read_bytes())
                self.assertEqual(asset, (resources / "mipmap-nodpi/tando_launcher.webp").read_bytes())
                self.assertIn(f"assets/branding/{channel}.webp", (MOBILE / "pubspec.yaml").read_text())

    def test_isolated_qa_copies_brand_assets(self):
        script = (MOBILE / "scripts/build_offline_qa.sh").read_text()
        self.assertIn('cp -R lib qa assets android_source pubspec.yaml pubspec.lock', script)

    def test_launcher_and_splash_use_flavor_resource(self):
        main = SOURCE / "main"
        manifest = ET.parse(main / "AndroidManifest.xml").getroot().find("application")
        self.assertEqual(manifest.get(ANDROID + "icon"), "@mipmap/tando_launcher")
        self.assertEqual(manifest.get(ANDROID + "roundIcon"), "@mipmap/tando_launcher")
        res = main / "res"
        adaptive = ET.parse(res / "mipmap-anydpi-v26/tando_launcher.xml").getroot()
        self.assertEqual(adaptive.find("foreground/inset").get(ANDROID + "drawable"),
                         "@drawable/tando_brand")
        for folder in ("drawable", "drawable-v21"):
            splash = ET.parse(res / folder / "launch_background.xml").getroot()
            self.assertIn("@drawable/tando_brand", [item.get(ANDROID + "drawable") for item in splash])
        for folder in ("values-v31", "values-night-v31"):
            styles = ET.parse(res / folder / "styles.xml").getroot()
            icon = styles.find("style/item[@name='android:windowSplashScreenAnimatedIcon']")
            self.assertEqual(icon.text, "@mipmap/tando_launcher")


if __name__ == "__main__":
    unittest.main()
