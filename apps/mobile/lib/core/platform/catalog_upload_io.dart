import 'dart:convert';
import 'dart:io';
import '../auth_contract.dart';

Future<AuthReply> uploadCatalogImage(String origin, String token,
    List<int> bytes, bool Function(Object?) validKey) async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);
  try {
    return await (() async {
      final request = await client.postUrl(Uri.parse('$origin/v1/images'));
      request.followRedirects = false;
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      final png = bytes.length >= pngSignature.length &&
        List.generate(pngSignature.length, (i) => bytes[i] == pngSignature[i]).every((match) => match);
      request.headers.contentType = ContentType('image', png ? 'png' : 'jpeg');
      request.contentLength = bytes.length;
      request.add(bytes);
      final response = await request.close();
      final data = <int>[];
      await for (final chunk in response) {
        if (data.length + chunk.length > 16384) throw const AuthFailure('invalid_response');
        data.addAll(chunk);
      }
      final decoded = jsonDecode(utf8.decode(data));
      final renewed = response.headers.value('x-tando-session');
      if (renewed != null && !validSessionToken(renewed)) throw const AuthFailure('invalid_response');
      if (response.statusCode != 201) {
        final code = decoded is Map ? decoded['error'] : null;
        throw AuthFailure(code is String ? code : 'image_unavailable', response.statusCode,
          response.statusCode == 401 || response.statusCode == 403 ? null : renewed);
      }
      if (decoded is! Map<String,dynamic> || !validKey(decoded['imageKey'])) throw const AuthFailure('invalid_image');
      return AuthReply(decoded, token: renewed);
    })().timeout(const Duration(seconds: 45));
  } on AuthFailure {
    rethrow;
  } catch (_) {
    throw const AuthFailure('image_unavailable');
  } finally { client.close(force: true); }
}
