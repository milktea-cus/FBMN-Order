import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/services.dart';

/// Tân Đô custom channels are registered by the Android host only.
/// Preserve the native channel contract while refusing browser invocations
/// before reaching Flutter's binary messenger.
class NativeChannel {
  const NativeChannel(this.name);
  final String name;

  static bool get available => !kIsWeb;

  MethodChannel get _channel => MethodChannel(name);

  Future<T?> invokeMethod<T>(String method, [Object? arguments]) async {
    if (!available) throw UnsupportedError('Android channel unavailable on web');
    return _channel.invokeMethod<T>(method, arguments);
  }

  Future<Map<K, V>?> invokeMapMethod<K, V>(String method,
      [Object? arguments]) async {
    if (!available) throw UnsupportedError('Android channel unavailable on web');
    return _channel.invokeMapMethod<K, V>(method, arguments);
  }

  void setMethodCallHandler(Future<dynamic> Function(MethodCall)? handler) {
    if (available) _channel.setMethodCallHandler(handler);
  }
}
