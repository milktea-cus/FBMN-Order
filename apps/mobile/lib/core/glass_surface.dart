import 'dart:ui' show ImageFilter;
import 'package:flutter/material.dart';

/// A clipped, bounded blur; never blur the whole route or change touch targets.
class GlassSurface extends StatelessWidget {
  const GlassSurface({super.key, this.radius = 20, this.opacity = .72, this.child});
  final double radius, opacity;
  final Widget? child;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final reduceEffects = MediaQuery.disableAnimationsOf(context) ||
        MediaQuery.highContrastOf(context);
    final surface = DecoratedBox(decoration: BoxDecoration(
      color: scheme.surface.withValues(alpha: reduceEffects ? 1 : opacity),
      border: Border.all(color: scheme.outlineVariant.withValues(alpha: .38)),
    ), child: child ?? const SizedBox.expand());
    return ClipRRect(borderRadius: BorderRadius.circular(radius), child: reduceEffects
      ? surface : BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10), child: surface,
      ));
  }
}

/// A clean Sales gradient; Customer retains its local reference artwork.
/// Authentication never waits for an image download.
class LoginBackdrop extends StatelessWidget {
  const LoginBackdrop({super.key, required this.admin});
  final bool admin;
  static String asset(bool admin) => admin
    ? 'assets/branding/login-admin.webp' : 'assets/branding/login-customer.webp';

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ExcludeSemantics(child: LayoutBuilder(builder: (context, constraints) =>
      Stack(fit: StackFit.expand, children: [
        DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(
          begin: Alignment.topCenter, end: Alignment.bottomCenter,
          colors: admin
            ? [scheme.surface, Color.lerp(scheme.surface, scheme.primaryContainer, .65)!]
            : [scheme.surface, scheme.primaryContainer, scheme.secondaryContainer],
        ))),
        if (!admin) Positioned(left: 0, right: 0, bottom: 0, height: constraints.maxHeight * .58,
          child: ShaderMask(blendMode: BlendMode.dstIn,
            shaderCallback: (bounds) => const LinearGradient(
              begin: Alignment.topCenter, end: Alignment.bottomCenter,
              colors: [Colors.transparent, Colors.black, Colors.black],
              stops: [0, .35, 1],
            ).createShader(bounds),
            child: Image.asset(asset(admin), fit: BoxFit.cover,
              alignment: Alignment.bottomCenter,
              errorBuilder: (_, _, _) => const SizedBox.shrink()))),
      ]),
    ));
  }
}
