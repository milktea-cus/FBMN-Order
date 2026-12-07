import 'dart:convert';
import 'dart:js_interop';
import '../auth_contract.dart';

@JS('tandoBrowserRequest')
external JSPromise<JSString> _request(String path, String method, String? body, String? handle);

@JS('sessionStorage')
external _Storage get _sessionStorage;

extension type _Storage(JSObject _) implements JSObject {
  external String? getItem(String key);
  external void setItem(String key, String value);
  external void removeItem(String key);
}

const _logoutKey = 'tando.pending-browser-logout.v2';

class _CookieSessionStore implements BrowserSessionStore {
  String? _handle = browserRestoreHandle;
  String? _pending;

  @override
  String? get pendingLogout {
    String? value = _pending;
    try { value ??= _sessionStorage.getItem(_logoutKey); } catch (_) {}
    return value == browserRestoreHandle || (value != null && browserAccountId(value) != null)
        ? value : null;
  }

  @override
  Future<void> beginLogout(String handle) async {
    // The restore sentinel is a blocked intent, never sent to logout.
    if (handle != browserRestoreHandle && browserAccountId(handle) == null) {
      throw const AuthFailure('storage');
    }
    _pending = handle;
    // A per-tab noncredential intent survives reload while logout is offline.
    // No cookie, bearer or provider token is ever read or stored here.
    try { _sessionStorage.setItem(_logoutKey, handle); } catch (_) {}
  }

  @override
  Future<void> finishLogout() async {
    try { _sessionStorage.removeItem(_logoutKey); } catch (_) {}
    _pending = null;
  }

  @override
  Future<String?> read() async => _handle;

  @override
  Future<void> write(String token) async {
    if (browserAccountId(token) == null) throw const AuthFailure('storage');
    _handle = token;
  }

  @override
  Future<void> clear() async { _handle = null; }
}

SessionStore createBrowserSessionStore() => _CookieSessionStore();

/// Same-origin browser transport. The JS bridge uses Fetch + Web Locks so
/// cookie rotation and logout cannot race across concurrent tabs.
class TandoAuthApi implements AuthApi {
  TandoAuthApi({String origin = const String.fromEnvironment('TANDO_API_ORIGIN'),
    Object? Function()? clientFactory});

  static Uri? parseOrigin(String value) => null;
  bool _closed = false;
  void close() { _closed = true; }

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    if (_closed) throw const AuthFailure('unavailable');
    if (!RegExp(r'^/api/v1/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*$').hasMatch(path)) {
      throw const AuthFailure('invalid_response');
    }
    final account = token == null ? null : browserAccountId(token);
    if (token != null && account == null) {
      throw const AuthFailure('unauthorized', 401);
    }
    try {
      final result = (await _request(path, method,
          body == null ? null : jsonEncode(body), token).toDart).toDart;
      if (_closed) throw const AuthFailure('session_changed');
      final decoded = jsonDecode(result);
      if (decoded is! Map || decoded['status'] is! int ||
          decoded['body'] is! Map<String, dynamic>) {
        throw const AuthFailure('invalid_response');
      }
      final status = decoded['status'] as int;
      final data = decoded['body'] as Map<String, dynamic>;
      if (status < 200 || status >= 300) {
        final code = data['error'];
        throw AuthFailure(code is String ? code : 'auth_rejected', status);
      }
      if (path == '/api/v1/auth/login' || path == '/api/v1/me') {
        final user = AuthAccount.fromReply(AuthReply(data));
        if (user.role != 'CUSTOMER') throw const AuthFailure('wrong_role', 403);
        final handle = data['session'];
        if (handle is! String || browserAccountId(handle) != user.id) {
          throw const AuthFailure('invalid_response');
        }
        if (account != null && (account != user.id || token != handle)) {
          throw const AuthFailure('unauthorized', 401);
        }
        return AuthReply(data, token: handle);
      }
      return AuthReply(data);
    } on AuthFailure {
      rethrow;
    } catch (_) {
      throw const AuthFailure('unavailable');
    }
  }
}
