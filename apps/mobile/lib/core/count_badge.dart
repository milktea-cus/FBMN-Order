import 'dart:async';
import 'package:flutter/material.dart';
import 'auth_api.dart';

/// Consistent high-contrast count on both channels; zero stays hidden.
class RedCountBadge extends StatelessWidget {
  const RedCountBadge({super.key, required this.count, required this.child});
  final int count;
  final Widget child;

  @override
  Widget build(BuildContext context) => Badge(
    backgroundColor: const Color(0xFFB91C1C), textColor: Colors.white,
    isLabelVisible: count > 0, label: Text(count > 99 ? '99+' : '$count'),
    child: child,
  );
}

/// Initial/resume reads reuse the coalesced cart cache. Confirmed PUT/reorder
/// replies update the count directly; checkout/ambiguous writes reconcile.
class CartBadgeButton extends StatefulWidget {
  const CartBadgeButton({super.key, required this.session, required this.token,
    required this.sessionError, required this.onPressed});
  final SessionManager session;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback? onPressed;

  @override
  State<CartBadgeButton> createState() => _CartBadgeButtonState();
}

class _CartBadgeButtonState extends State<CartBadgeButton> with WidgetsBindingObserver {
  StreamSubscription<Set<ReadDomain>>? _changes;
  bool _reading = false, _again = false, _backgrounded = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _changes = widget.session.readChanges.listen((domains) {
      if (mounted && !_backgrounded && domains.contains(ReadDomain.cart) &&
          !widget.session.cartQuantityCurrent) {
        unawaited(_refresh());
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_refresh());
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      _backgrounded = true;
    } else if (state == AppLifecycleState.resumed && _backgrounded) {
      _backgrounded = false;
      unawaited(_refresh());
    }
  }

  Future<void> _refresh() async {
    // The badge is not an approval probe. Pending users cannot read a
    // priced cart; home/catalog and session validation refresh approval.
    if (!mounted || _backgrounded || widget.session.canViewPrice == false) return;
    if (_reading) { _again = true; return; }
    _reading = true;
    try {
      await widget.session.call('/api/v1/me/cart', token: widget.token);
    } catch (error) {
      if (mounted && error is AuthFailure && error.invalidSession) widget.sessionError(error);
    } finally {
      _reading = false;
      final again = _again;
      _again = false;
      if (mounted && again && !widget.session.cartQuantityCurrent) unawaited(_refresh());
    }
  }

  @override
  void dispose() {
    unawaited(_changes?.cancel());
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<int?>(
    valueListenable: widget.session.cartQuantity,
    builder: (_, count, _) => IconButton(tooltip: 'Giỏ hàng', onPressed: widget.onPressed,
      icon: RedCountBadge(key: const ValueKey('cart-count-badge'), count: count ?? 0,
        child: const Icon(Icons.shopping_cart_outlined))),
  );
}
