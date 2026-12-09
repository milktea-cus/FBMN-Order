#!/usr/bin/env bash
# Disposable Android copy; production signing/scaffold are untouched.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  admin) package=vn.fbmn.sales.qa; label='FBMN Sales QA' ;;
  customer) package=vn.fbmn.order.qa; label='FBMN Order QA' ;;
  *) echo 'Use admin or customer' >&2; exit 1 ;;
esac
flavor="$1"
out="$(pwd)/build/offline-qa"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
test -z "${TANDO_SIGNING_STORE:-}" && test -z "${TANDO_SIGNING_PASSWORD:-}"
unset FBMN_ADMIN_RELEASE_ORIGIN FBMN_ADMIN_APPLICATION_ID FBMN_LINK_HOST
mkdir -p "$out" "$tmp/mobile/scripts"
cp -R lib qa assets android_source pubspec.yaml pubspec.lock "$tmp/mobile/"
cp scripts/bootstrap_android.sh "$tmp/mobile/scripts/"
cd "$tmp/mobile"
bash scripts/bootstrap_android.sh
python3 - <<'PY'
from pathlib import Path
import xml.etree.ElementTree as ET
gradle = Path("android/app/build.gradle.kts")
source = gradle.read_text()
pairs = {
    'applicationId = adminApplicationId': 'applicationId = "vn.fbmn.sales.qa"',
    'applicationId = "vn.fbmn.order"': 'applicationId = "vn.fbmn.order.qa"',
    '"FBMN Sales"': '"FBMN Sales QA"',
    '"FBMN Order"': '"FBMN Order QA"',
}
for old, new in pairs.items():
    assert source.count(old) == 1, old
    source = source.replace(old, new)
firebase = '    implementation("com.google.firebase:firebase-messaging:24.1.2")\n'
assert source.count(firebase) == 1
source = source.replace(firebase, '')
# Google Code Scanner brings Play Services and network-capable components.
# The synthetic offline fixture has no routing or camera/scanner integration.
scanner = '    add("customerImplementation", "com.google.android.gms:play-services-code-scanner:16.1.0")\n'
assert source.count(scanner) == 1
source = source.replace(scanner, '')
gradle.write_text(source)

# Includes Flutter-generated debug/profile manifests. Verify final merged APK too.
ns = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ns)
for path in Path("android/app/src").rglob("AndroidManifest.xml"):
    tree = ET.parse(path)
    root = tree.getroot()
    for elem in list(root):
        if elem.tag.startswith("uses-permission") and elem.get(f"{{{ns}}}name") in {
            "android.permission.INTERNET", "android.permission.REQUEST_INSTALL_PACKAGES",
            "android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION",
            "android.permission.POST_NOTIFICATIONS", "android.permission.CAMERA"
        }:
            root.remove(elem)
    app = root.find('application')
    if app is not None:
        for elem in list(app):
            name = elem.get(f'{{{ns}}}name', '')
            if (elem.tag == 'service' and name == '.TandoMessagingService') or (elem.tag == 'meta-data' and name.startswith('firebase_')):
                app.remove(elem)
        # Keep the QA launcher only; never claim production invitation URLs.
        for activity in app.findall('activity'):
            for intent_filter in activity.findall('intent-filter'):
                if any(action.get(f"{{{ns}}}name") == "android.intent.action.VIEW"
                       for action in intent_filter.findall('action')):
                    activity.remove(intent_filter)
    tree.write(path, encoding="unicode")
# The isolated fixture has no native auth, push or NPP bridge; remove their sources.
# Real flavors retain these files and run their native tests before this step.
kotlin = Path('android/app/src/main/kotlin/vn/tando/tando')
for source in ('TandoMessagingService.kt', 'AuthSession.kt', 'CustomerRelayState.kt', 'CustomerRelayContract.kt'):
    (kotlin / source).unlink()
for flavor in ("admin", "customer"):
    (Path("android/app/src") / flavor / "kotlin/vn/tando/tando/CustomerRouteBridge.kt").unlink()
activity = Path("android/app/src/main/kotlin/vn/tando/tando/MainActivity.kt")
activity.write_text(
    "package vn.tando.tando\n\n"
    "import io.flutter.embedding.android.FlutterActivity\n\n"
    "class MainActivity : FlutterActivity()\n"
)
PY
flutter pub get --enforce-lockfile
log="$tmp/build.log"
for attempt in 1 2 3; do
  if flutter build apk --debug --flavor "$flavor" -t "qa/main_$flavor.dart" 2>&1 | tee "$log"; then
    break
  fi
  if [ "$attempt" -eq 3 ] || ! grep -Eqi '429|Too Many Requests' "$log"; then exit 1; fi
  sleep "$((30 * attempt))"
done
apk="build/app/outputs/flutter-apk/app-$flavor-debug.apk"
test -s "$apk"
aapt="$(find "$ANDROID_HOME/build-tools" -name aapt -type f | sort -V | tail -1)"
test -x "$aapt"
badging="$("$aapt" dump badging "$apk")"
grep -F "package: name='$package'" <<< "$badging"
grep -F "application-label:'$label'" <<< "$badging"
permissions="$("$aapt" dump permissions "$apk")"
if grep -Eq 'android\.permission\.(INTERNET|REQUEST_INSTALL_PACKAGES|ACCESS_COARSE_LOCATION|ACCESS_FINE_LOCATION|POST_NOTIFICATIONS|CAMERA)|com\.google\.android\.c2dm\.permission\.RECEIVE' <<< "$permissions"; then
  echo "QA APK contains a forbidden permission" >&2
  printf '%s\n' "$permissions" >&2
  exit 1
fi
cp "$apk" "$out/tando-$flavor-qa.apk"
(cd "$out" && sha256sum "tando-$flavor-qa.apk" > "tando-$flavor-qa.sha256")
echo "Verified isolated offline QA artifact: $package"
