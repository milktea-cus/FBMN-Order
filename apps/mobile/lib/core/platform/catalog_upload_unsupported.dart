import '../auth_contract.dart';

/// Catalog writes belong to the Android-only Admin app.
Future<AuthReply> uploadCatalogImage(String origin, String token,
    List<int> bytes, bool Function(Object?) validKey) async {
  throw const AuthFailure('forbidden', 403);
}
