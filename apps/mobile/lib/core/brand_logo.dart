import 'package:flutter/material.dart';
import 'catalog_images.dart';

/// The two app channels deliberately have independent visual identities.
class TandoBrandLogo extends StatelessWidget {
  const TandoBrandLogo({super.key, required this.admin, required this.size, this.width});

  final bool admin;
  final double size;
  final double? width;

  static String assetFor(bool admin) =>
      admin ? 'assets/branding/admin.webp' : 'assets/branding/customer.webp';

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      assetFor(admin),
      key: const ValueKey('tando-brand-logo'),
      width: width ?? size,
      height: size,
      fit: BoxFit.contain,
      semanticLabel: admin ? 'FBMN Sales' : 'FBMN Order',
    );
  }
}


/// The public Resolver logo contract is separate from catalog uploads.
/// Keep the full validated metadata in the confirmed NPP identity, even if
/// this app version cannot render that particular public branding path.
bool validNppLogoKey(Object? value) => value is String &&
    value.length <= 240 &&
    RegExp(r'^[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*\.(webp|png|jpg|jpeg)$')
        .firstMatch(value)?.group(0) == value;

/// Only fetch the two supported public image routes at the selected NPP's
/// trusted image origin. No arbitrary URL, path, credential or catalog
/// upload authorization is derived from the Resolver's optional logo.
String? nppLogoUrl(String origin, Object? key) {
  if (CatalogImages.parseOrigin(origin) != origin || !validNppLogoKey(key)) {
    return null;
  }
  if (CatalogImages.valid(key)) return '$origin/v1/images/$key';
  if (key == 'branding/fbmn-transparent-logo.webp') return '$origin/$key';
  return null;
}

class NppBrandLogo extends StatelessWidget {
  const NppBrandLogo({super.key, required this.logoKey, required this.size});
  final String? logoKey;
  final double size;

  @override
  Widget build(BuildContext context) {
    final fallback = TandoBrandLogo(admin: false, size: size);
    final url = nppLogoUrl(CatalogImages.originFor(context), logoKey);
    if (url == null) return fallback;
    return Image.network(
      url,
      key: const ValueKey('npp-brand-logo'),
      width: size,
      height: size,
      fit: BoxFit.contain,
      semanticLabel: 'Logo nhà phân phối',
      errorBuilder: (_, _, _) => fallback,
    );
  }
}
