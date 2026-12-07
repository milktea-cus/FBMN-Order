import 'package:flutter/material.dart';

/// The two app channels deliberately have independent visual identities.
class TandoBrandLogo extends StatelessWidget {
  const TandoBrandLogo({super.key, required this.admin, required this.size});

  final bool admin;
  final double size;

  static String assetFor(bool admin) =>
      admin ? 'assets/branding/admin.webp' : 'assets/branding/customer.webp';

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      assetFor(admin),
      key: const ValueKey('tando-brand-logo'),
      width: size,
      height: size,
      fit: BoxFit.contain,
      semanticLabel: admin ? 'Tân Đô Sales' : 'Tân Đô F&B',
    );
  }
}
