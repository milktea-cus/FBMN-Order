import '../auth_contract.dart';

/// Deliberately unavailable until the browser cookie transport is implemented.
/// Never send Android bearer credentials from a browser.
class TandoAuthApi implements AuthApi {
  TandoAuthApi({String origin = const String.fromEnvironment('TANDO_API_ORIGIN'),
    Object? Function()? clientFactory});

  static Uri? parseOrigin(String value) => null;

  void close() {}

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    throw const AuthFailure('not_configured');
  }
}

SessionStore createBrowserSessionStore() => throw UnsupportedError('Browser session unavailable');
