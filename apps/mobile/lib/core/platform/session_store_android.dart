import '../auth_contract.dart';
import 'native_channel.dart';

class AndroidSessionStore implements SessionStore {
  static const _channel = NativeChannel('vn.tando/auth_session');

  @override
  Future<String?> read() async {
    final token = await _channel.invokeMethod<String>('read');
    if (token != null && !validSessionToken(token)) throw const AuthFailure('storage');
    return token;
  }

  @override
  Future<void> write(String token) async {
    if (!validSessionToken(token)) throw const AuthFailure('storage');
    await _channel.invokeMethod<void>('write', token);
  }

  Future<void> rotate(String expected, String token) async {
    if (!validSessionToken(expected) || !validSessionToken(token)) throw const AuthFailure('storage');
    await _channel.invokeMethod<void>('rotate', {'expected': expected, 'token': token});
  }

  @override
  Future<void> clear() => _channel.invokeMethod<void>('clear');
}
