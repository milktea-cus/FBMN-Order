# Tân Đô mobile branding

- `customer.webp`: exact original 180 × 180 WebP provided by the owner; retained without re-encoding.
- `admin.webp`: 512 × 512 WebP variant created for Sales with Tân Đô mascot, shopping cart and small lower-right gear.
- Flutter uses these files for auth and authenticated app bar. Android flavor source sets use byte-identical copies for launch/splash, legacy launcher and adaptive launcher. The 19% adaptive foreground inset keeps the central mark within the Android safe area.
- To change either image, update the three copies for the selected channel and the expected digest in `scripts/test_branding.py`; no SDK-generated Android files are checked in.
- App version is raised to 0.1.1+2 to allow an update of the existing installation. IDs and signing identities are unchanged. Both channels use the owner-authorized versioned release process in docs/apk-release.md after reviewed main CI and the matching Worker deployment. The initial Admin pilot has been retired.
