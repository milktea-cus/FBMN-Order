import 'package:flutter/material.dart';
import 'platform/native_channel.dart';
import 'platform/catalog_upload_unsupported.dart'
    if (dart.library.io) 'platform/catalog_upload_io.dart';
import 'auth_api.dart';

class CatalogImages {
  // Per-instance Admin/PWA config; the shared Customer resolver will inject
  // its scoped runtime configuration in LOT 04/06. No inherited default host.
  static final origin = parseOrigin(const String.fromEnvironment('FBMN_IMAGE_ORIGIN')) ?? '';

  static String? parseOrigin(String value) {
    if (!RegExp(r'^https://[a-z0-9.-]+
  static final _key = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png)$');
  static const _channel = NativeChannel('vn.tando/catalog_image');
  static bool valid(Object? key) => key is String && _key.firstMatch(key)?.group(0) == key;

  static Future<String?> pickAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pick');

  static Future<String?> pickPopupAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pickPopup');

  static Future<String?> _pickAndUpload(AuthApi api, String token, String method) async {
    if (!NativeChannel.available) throw const AuthFailure('forbidden', 403);
    if (origin.isEmpty) throw const AuthFailure('not_configured', 503);
    if (!validSessionToken(token)) throw const AuthFailure('unauthorized', 401);
    final bytes = await _channel.invokeMethod<Object>(method);
    if (bytes == null) return null;
    if (bytes is! List<int> || bytes.length < 4 || bytes.length > 2 * 1024 * 1024) {
      throw const AuthFailure('invalid_image');
    }
    // Resolve the current credential AFTER the native picker returns (and after
    // any pending foreground validation), not the token captured by the dialog.
    final reply = api is SessionManager
      ? await api.request(token, (actual) => uploadCatalogImage(origin, actual, bytes, valid))
      : await uploadCatalogImage(origin, token, bytes, valid);
    final key = reply.data['imageKey'];
    if (!valid(key)) throw const AuthFailure('invalid_image');
    return key as String;
  }
}

class CatalogImage extends StatelessWidget {
  const CatalogImage({super.key, required this.imageKey, required this.size});
  final Object? imageKey;
  final double size;
  @override
  Widget build(BuildContext context) {
    Widget placeholder() => Container(width: size, height: size,
      alignment: Alignment.center, color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: Icon(Icons.inventory_2_outlined, size: size / 2));
    if (!CatalogImages.canDisplay(imageKey)) return placeholder();
    return ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.network(
      '${CatalogImages.origin}/v1/images/$imageKey',
      width: size, height: size, fit: BoxFit.contain,
      errorBuilder: (_, _, _) => placeholder(),
    ));
  }
}
).hasMatch(value) ||
        value.contains('tando') || value.contains('tan-do') ||
        value.contains('ik5uf7pptx22qo81b0vzfr2e')) return null;
    final uri = Uri.tryParse(value);
    if (uri == null || uri.host.isEmpty || uri.userInfo.isNotEmpty ||
        uri.hasQuery || uri.hasFragment || uri.path.isNotEmpty) return null;
    final labels = uri.host.split('.');
    final label = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?
  static final _key = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png)$');
  static const _channel = NativeChannel('vn.tando/catalog_image');
  static bool valid(Object? key) => key is String && _key.firstMatch(key)?.group(0) == key;

  static Future<String?> pickAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pick');

  static Future<String?> pickPopupAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pickPopup');

  static Future<String?> _pickAndUpload(AuthApi api, String token, String method) async {
    if (!NativeChannel.available) throw const AuthFailure('forbidden', 403);
    if (!validSessionToken(token)) throw const AuthFailure('unauthorized', 401);
    final bytes = await _channel.invokeMethod<Object>(method);
    if (bytes == null) return null;
    if (bytes is! List<int> || bytes.length < 4 || bytes.length > 2 * 1024 * 1024) {
      throw const AuthFailure('invalid_image');
    }
    // Resolve the current credential AFTER the native picker returns (and after
    // any pending foreground validation), not the token captured by the dialog.
    final reply = api is SessionManager
      ? await api.request(token, (actual) => uploadCatalogImage(origin, actual, bytes, valid))
      : await uploadCatalogImage(origin, token, bytes, valid);
    final key = reply.data['imageKey'];
    if (!valid(key)) throw const AuthFailure('invalid_image');
    return key as String;
  }
}

class CatalogImage extends StatelessWidget {
  const CatalogImage({super.key, required this.imageKey, required this.size});
  final Object? imageKey;
  final double size;
  @override
  Widget build(BuildContext context) {
    Widget placeholder() => Container(width: size, height: size,
      alignment: Alignment.center, color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: Icon(Icons.inventory_2_outlined, size: size / 2));
    if (!CatalogImages.valid(imageKey)) return placeholder();
    return ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.network(
      '${CatalogImages.origin}/v1/images/$imageKey',
      width: size, height: size, fit: BoxFit.contain,
      errorBuilder: (_, _, _) => placeholder(),
    ));
  }
}
);
    if (labels.length < 2 || !labels.every(label.hasMatch) ||
        !RegExp(r'^[a-z]').hasMatch(labels.last) ||
        const {'local', 'localhost', 'internal'}.contains(labels.last)) return null;
    return uri.origin == value ? value : null;
  }
  static bool canDisplay(Object? key) => origin.isNotEmpty && valid(key);
  static final _key = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png)$');
  static const _channel = NativeChannel('vn.tando/catalog_image');
  static bool valid(Object? key) => key is String && _key.firstMatch(key)?.group(0) == key;

  static Future<String?> pickAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pick');

  static Future<String?> pickPopupAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pickPopup');

  static Future<String?> _pickAndUpload(AuthApi api, String token, String method) async {
    if (!NativeChannel.available) throw const AuthFailure('forbidden', 403);
    if (!validSessionToken(token)) throw const AuthFailure('unauthorized', 401);
    final bytes = await _channel.invokeMethod<Object>(method);
    if (bytes == null) return null;
    if (bytes is! List<int> || bytes.length < 4 || bytes.length > 2 * 1024 * 1024) {
      throw const AuthFailure('invalid_image');
    }
    // Resolve the current credential AFTER the native picker returns (and after
    // any pending foreground validation), not the token captured by the dialog.
    final reply = api is SessionManager
      ? await api.request(token, (actual) => uploadCatalogImage(origin, actual, bytes, valid))
      : await uploadCatalogImage(origin, token, bytes, valid);
    final key = reply.data['imageKey'];
    if (!valid(key)) throw const AuthFailure('invalid_image');
    return key as String;
  }
}

class CatalogImage extends StatelessWidget {
  const CatalogImage({super.key, required this.imageKey, required this.size});
  final Object? imageKey;
  final double size;
  @override
  Widget build(BuildContext context) {
    Widget placeholder() => Container(width: size, height: size,
      alignment: Alignment.center, color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: Icon(Icons.inventory_2_outlined, size: size / 2));
    if (!CatalogImages.valid(imageKey)) return placeholder();
    return ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.network(
      '${CatalogImages.origin}/v1/images/$imageKey',
      width: size, height: size, fit: BoxFit.contain,
      errorBuilder: (_, _, _) => placeholder(),
    ));
  }
}
