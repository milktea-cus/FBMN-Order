import 'dart:convert';
import 'dart:js_interop';
import '../auth_contract.dart';

@JS('tandoBrowserRequest')
external JSPromise<JSString> _request(String path, String method, String? body, String? handle);

@JS('sessionStorage')
external _Storage get _sessionStorage;
@JS('localStorage')
external _Storage get _localStorage;

extension type _Storage(JSObject _) implements JSObject {
  external int get length;
  external String? key(int index);
  external String? getItem(String key);
  external void setItem(String key, String value);
  external void removeItem(String key);
}

const _logoutKey = 'tando.pending-browser-logout.v2';
const _logoutPrefix = 'tando.pending-browser-logout.v3:';

class _CookieSessionStore implements BrowserSessionStore {
  String? _handle = browserRestoreHandle;
  String? _pending;

  @override
  String? get pendingLogout {
    if(_pending!=null)return _pending;
    // Old per-tab records remain recoverable. Unknown-cookie intent is
    // deliberately tab-local; only an explicit action may select a target.
    String? legacy;
    try{legacy=_sessionStorage.getItem(_logoutKey);}catch(_){}
    if(legacy==browserRestoreHandle||(legacy!=null&&browserAccountId(legacy)!=null)){
      return _pending=legacy;
    }
    try{
      final keys=<String>[];
      for(var i=0;i<_localStorage.length;i++){
        final key=_localStorage.key(i);
        if(key!=null&&key.startsWith(_logoutPrefix))keys.add(key);
      }
      keys.sort();
      for(final key in keys){
        final handle=key.substring(_logoutPrefix.length);
        if(browserAccountId(handle)!=null&&_localStorage.getItem(key)==handle){
          return _pending=handle;
        }
      }
    }catch(_){
      // Cannot safely determine whether an exact logout is still pending.
      throw const AuthFailure('storage');
    }
    return null;
  }

  @override
  Future<void> beginLogout(String handle) async {
    if(handle!=browserRestoreHandle&&browserAccountId(handle)==null){
      throw const AuthFailure('storage');
    }
    _pending=handle;
    if(handle!=browserRestoreHandle){
      // Noncredential generation only, shared across windows and restarts.
      // Separate keys ensure concurrent logouts cannot overwrite one another.
      try{
        _localStorage.setItem('$_logoutPrefix$handle',handle);
        if(_localStorage.getItem('$_logoutPrefix$handle')!=handle)throw StateError('storage');
        if(_sessionStorage.getItem(_logoutKey)==browserRestoreHandle||
           _sessionStorage.getItem(_logoutKey)==handle){
          _sessionStorage.removeItem(_logoutKey);
        }
        return;
      }catch(_){
        // Still try server logout when storage is unavailable; keep the
        // existing tab-local fallback and do not report offline success.
      }
    }
    try{_sessionStorage.setItem(_logoutKey,handle);}catch(_){}
  }

  @override
  Future<void> finishLogout({bool allowUnavailable = false}) async {
    // beginLogout pins the target in memory before server confirmation. Only
    // that exact generation can be removed; never scan for another target
    // after an explicit clear has already been verified by the edge.
    final completed=allowUnavailable?_pending:pendingLogout;
    if(completed!=null&&completed!=browserRestoreHandle){
      try{
        final key='$_logoutPrefix$completed';
        if(_localStorage.getItem(key)==completed)_localStorage.removeItem(key);
        if(_localStorage.getItem(key)!=null)throw const AuthFailure('storage');
      }catch(_){
        if(!allowUnavailable)throw const AuthFailure('storage');
        // A stale exact-generation intent is harmless after verified logout;
        // if storage returns later it cannot revoke a replacement cookie.
      }
    }
    try{
      if(_sessionStorage.getItem(_logoutKey)==completed)_sessionStorage.removeItem(_logoutKey);
    }catch(_){}
    _pending=null;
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
