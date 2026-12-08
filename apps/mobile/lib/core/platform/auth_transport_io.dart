import 'dart:async';
import 'dart:convert';
import 'dart:io';
import '../auth_contract.dart';

/// Android HTTP client. No redirects, no credential logging, no fallback host.
class TandoAuthApi implements AuthApi {
  TandoAuthApi({String origin = const String.fromEnvironment('FBMN_API_ORIGIN'),
    HttpClient Function()? clientFactory})
      : _origin = parseOrigin(origin), _clientFactory = clientFactory ?? HttpClient.new;
  final Uri? _origin;
  final HttpClient Function() _clientFactory;
  HttpClient? _client;
  bool _closed = false;

  void close() {
    _closed = true;
    _client?.close(force: true);
    _client = null;
  }

  static Uri? parseOrigin(String value) {
    final syntax = RegExp(r'^https://[A-Za-z0-9.-]+(?::443)?/?$');
    if (syntax.firstMatch(value)?.group(0) != value ||
        RegExp(r'tando|tan-do|ik5uf7pptx22qo81b0vzfr2e', caseSensitive: false).hasMatch(value)) {
      return null;
    }
    final uri = Uri.tryParse(value);
    if (uri == null || uri.scheme != 'https' || uri.host.isEmpty ||
        uri.userInfo.isNotEmpty || uri.hasQuery || uri.hasFragment ||
        (uri.path.isNotEmpty && uri.path != '/') || uri.port != 443) {
      return null;
    }
    final labels = uri.host.split('.');
    final label = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$', caseSensitive: false);
    if (uri.host.length > 253 || labels.length < 2 ||
        labels.any((part) => !label.hasMatch(part)) ||
        !RegExp(r'^[a-z]', caseSensitive: false).hasMatch(labels.last) ||
        InternetAddress.tryParse(uri.host) != null) {
      return null;
    }
    return Uri(scheme: 'https', host: uri.host);
  }

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    final origin = _origin;
    if (origin == null) throw const AuthFailure('not_configured');
    if (!path.startsWith('/api/v1/') || path.contains('?') ||
        path.contains('#') || path.contains('..')) {
      throw const AuthFailure('invalid_response');
    }
    if (token != null && !validSessionToken(token)) {
      throw const AuthFailure('unauthorized', 401);
    }
    if (_closed) throw const AuthFailure('unavailable');
    // Two bounded homepage snapshots can exceed the ordinary 256 KiB cap.
    final homeAdmin = path == '/api/v1/admin/settings/home' ||
        path == '/api/v1/admin/settings/home/publish' || path == '/api/v1/admin/settings/home/unpublish';
    final maxResponseBytes = homeAdmin ? 1100 * 1024 : path == '/api/v1/me/home' ? 768 * 1024 : 256 * 1024;
    // Publish may validate 100 images in sequential batches of eight (8s each).
    // Login: 10s connection + 35s server work + up to 10s denial cleanup,
    // with 5s margin for transport. Ordinary API deadlines stay unchanged.
    final catalogSave=(method=='POST'&&const ['/api/v1/admin/catalog/products','/api/v1/admin/catalog/catalog/import'].contains(path)) ||
      (method=='PUT'&&RegExp(r'^/api/v1/admin/catalog/products/[^/]+
        ? const Duration(seconds: 120)
        : (path == '/api/v1/auth/login' || path == '/api/v1/auth/admin-login') && method == 'POST'
          ? const Duration(seconds: 60) : const Duration(seconds: 20);
    final client = _client ??= (_clientFactory()..connectionTimeout = const Duration(seconds: 10));
    HttpClientRequest? request;
    StreamIterator<List<int>>? reader;
    bool cancelled = false;
    try {
      return await (() async {
        final req = await client.openUrl(method, origin.replace(path: path));
        request = req;
        if (cancelled) {
          req.abort();
          throw const AuthFailure('unavailable');
        }
        req.followRedirects = false;
        req.headers.set('X-Tando-Client', 'android');
        req.headers.set('X-Tando-Price-View', '1');
        req.headers.set(HttpHeaders.acceptHeader, 'application/json');
        if (token != null) req.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
        if (body != null) {
          req.headers.contentType = ContentType.json;
          req.write(jsonEncode(body));
        }
        final res = await req.close();
        final stream = StreamIterator<List<int>>(res);
        if (cancelled) {
          await stream.cancel();
          throw const AuthFailure('unavailable');
        }
        reader = stream;
        final bytes = <int>[];
        while (await stream.moveNext()) {
          final chunk = stream.current;
          if (bytes.length + chunk.length > maxResponseBytes) {
            throw const AuthFailure('invalid_response');
          }
          bytes.addAll(chunk);
        }
        final dynamic decoded = jsonDecode(utf8.decode(bytes));
        if (decoded is! Map<String, dynamic>) throw const AuthFailure('invalid_response');
        final signed = res.headers.value('x-tando-session');
        if (signed != null && !validSessionToken(signed)) {
          throw const AuthFailure('invalid_response');
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          final error = decoded['error'];
          throw AuthFailure(error is String ? error : 'auth_rejected', res.statusCode,
            sessionRenewalAllowed(res.statusCode, error) ? signed : null);
        }
        return AuthReply(decoded, token: signed);
      })().timeout(deadline, onTimeout: () {
        cancelled = true;
        request?.abort();
        throw const AuthFailure('unavailable');
      });
    } on AuthFailure {
      rethrow;
    } catch (_) {
      throw const AuthFailure('unavailable');
    } finally {
      // Cancel only this response. Keep the shared pool for the next request.
      cancelled = true;
      final stream = reader;
      if (stream != null) unawaited(stream.cancel().catchError((Object _) {}));
    }
  }
}
).hasMatch(path));
    final deadline = (path == '/api/v1/admin/settings/home/publish' && method == 'POST') || catalogSave
        ? const Duration(seconds: 120)
        : (path == '/api/v1/auth/login' || path == '/api/v1/auth/admin-login') && method == 'POST'
          ? const Duration(seconds: 60) : const Duration(seconds: 20);
    final client = _client ??= (_clientFactory()..connectionTimeout = const Duration(seconds: 10));
    HttpClientRequest? request;
    StreamIterator<List<int>>? reader;
    bool cancelled = false;
    try {
      return await (() async {
        final req = await client.openUrl(method, origin.replace(path: path));
        request = req;
        if (cancelled) {
          req.abort();
          throw const AuthFailure('unavailable');
        }
        req.followRedirects = false;
        req.headers.set('X-Tando-Client', 'android');
        req.headers.set('X-Tando-Price-View', '1');
        req.headers.set(HttpHeaders.acceptHeader, 'application/json');
        if (token != null) req.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
        if (body != null) {
          req.headers.contentType = ContentType.json;
          req.write(jsonEncode(body));
        }
        final res = await req.close();
        final stream = StreamIterator<List<int>>(res);
        if (cancelled) {
          await stream.cancel();
          throw const AuthFailure('unavailable');
        }
        reader = stream;
        final bytes = <int>[];
        while (await stream.moveNext()) {
          final chunk = stream.current;
          if (bytes.length + chunk.length > maxResponseBytes) {
            throw const AuthFailure('invalid_response');
          }
          bytes.addAll(chunk);
        }
        final dynamic decoded = jsonDecode(utf8.decode(bytes));
        if (decoded is! Map<String, dynamic>) throw const AuthFailure('invalid_response');
        final signed = res.headers.value('x-tando-session');
        if (signed != null && !validSessionToken(signed)) {
          throw const AuthFailure('invalid_response');
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          final error = decoded['error'];
          throw AuthFailure(error is String ? error : 'auth_rejected', res.statusCode,
            sessionRenewalAllowed(res.statusCode, error) ? signed : null);
        }
        return AuthReply(decoded, token: signed);
      })().timeout(deadline, onTimeout: () {
        cancelled = true;
        request?.abort();
        throw const AuthFailure('unavailable');
      });
    } on AuthFailure {
      rethrow;
    } catch (_) {
      throw const AuthFailure('unavailable');
    } finally {
      // Cancel only this response. Keep the shared pool for the next request.
      cancelled = true;
      final stream = reader;
      if (stream != null) unawaited(stream.cancel().catchError((Object _) {}));
    }
  }
}
