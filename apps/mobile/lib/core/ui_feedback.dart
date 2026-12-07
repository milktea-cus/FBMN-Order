import 'package:flutter/material.dart';
import 'platform/native_channel.dart';

const utilityChannel = NativeChannel('vn.tando/ui');

/// Native short toast, including above a modal; transient fallback elsewhere.
Future<void> tandoToast(BuildContext context, String message, {bool error = false}) async {
  try {
    await utilityChannel.invokeMethod<void>('toast', {'message': message});
  } catch (_) {
    if (!context.mounted) {
      return;
    }
    final messenger = ScaffoldMessenger.maybeOf(context);
    messenger?.hideCurrentSnackBar();
    messenger?.showSnackBar(SnackBar(
      content: Text(message), duration: const Duration(seconds: 2),
      behavior: SnackBarBehavior.floating,
      backgroundColor: error ? Theme.of(context).colorScheme.error : null,
    ));
  }
}
