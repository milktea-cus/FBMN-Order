import 'package:flutter/material.dart';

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
