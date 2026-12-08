import 'dart:math';
import 'auth_api.dart';

String operationId() {
  final random = Random.secure();
  final bytes = List.generate(16, (_) => random.nextInt(256));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  final h = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0,8)}-${h.substring(8,12)}-${h.substring(12,16)}-${h.substring(16,20)}-${h.substring(20)}';
}

class AdminOrderClient {
  const AdminOrderClient(this.api,this.token,{this.staff=false});
  final bool staff;
  final AuthApi api;
  final String token;
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body}) =>
    api.call('/api/v1/admin/$path',method:method,body:body,token:token);
}

