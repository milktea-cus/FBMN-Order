import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

typedef Json = Map<String, dynamic>;
Json jsonMap(Object? value) {
  if (value is! Map<String, dynamic>) {
    throw const ControlFailure('invalid_response');
  }
  return value;
}
List<Json> jsonRows(Object? value) {
  if (value is! List) throw const ControlFailure('invalid_response');
  return value.map(jsonMap).toList(growable: false);
}
String display(Object? value) => value == null || value == '' ? '—' : value.toString();
class ControlFailure implements Exception {
  const ControlFailure(this.code, [this.status = 0]);
  final String code;
  final int status;
  String get message => switch (code) {
    'not_configured' => 'Chưa cấu hình máy chủ FBMN Control.',
    'unauthorized' => 'Phiên không hợp lệ hoặc không có quyền Super Admin.',
    'reauth_required' => 'Cần đăng nhập lại. Chưa tự gửi lại thao tác.',
    'state_conflict' => 'Trạng thái đã thay đổi hoặc chưa đủ điều kiện. Hãy tải lại.',
    'rate_limited' => 'Quá nhiều yêu cầu. Vui lòng thử lại sau.',
    'invalid_request' => 'Thông tin không hợp lệ. Kiểm tra các trường đã nhập.',
    'not_found' => 'Không tìm thấy hồ sơ.',
    'auth_unavailable' => 'Dịch vụ xác thực chưa khả dụng.',
    'invalid_response' => 'Phản hồi không hợp lệ.',
    _ => 'Không xác định được kết quả. Tải lại hồ sơ trước khi thử lại.',
  };
}
Uri? safeHttps(String raw, {bool originOnly = false}) {
  if (raw.length > 500 || !RegExp(r'^https://[a-z0-9.-]+(?:/[A-Za-z0-9_.~/-]*)?$').hasMatch(raw)) return null;
  final u = Uri.tryParse(raw);
  if (u == null || u.scheme != 'https' || u.userInfo.isNotEmpty ||
      u.hasPort || u.hasQuery || u.hasFragment || u.host.contains('tando') ||
      u.host.contains('tan-do') || raw.split('/').any((s) => s == '.' || s == '..')) { return null; }
  final labels = u.host.split('.');
  final label = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');
  if (labels.length < 2 || labels.any((s) => !label.hasMatch(s)) ||
      !RegExp(r'^[a-z]').hasMatch(labels.last) ||
      {'localhost','local','internal','invalid','test'}.contains(labels.last)) { return null; }
  if (originOnly && raw != u.origin) return null;
  return u;
}
String? inviteLink(Json route, String trustedOrigin) {
  final c = route['code'], raw = route['link'];
  if (route['state'] != 'ACTIVE' || c is! String || raw is! String ||
      !RegExp(r'^[A-Z0-9][A-Z0-9_-]{2,47}$').hasMatch(c) ||
      safeHttps(trustedOrigin, originOnly:true)==null ||
      raw != '$trustedOrigin/npp/$c' || safeHttps(raw)==null) { return null; }
  return raw;
}
abstract interface class ControlClient {
  Future<Json> post(String action, Json body, {String? token});
  void close();
}
class HttpControlClient implements ControlClient {
  HttpControlClient({String origin = const String.fromEnvironment('FBMN_CONTROL_API_ORIGIN')})
      : _origin = safeHttps(origin, originOnly:true);
  final Uri? _origin;
  final HttpClient _http = HttpClient()..connectionTimeout=const Duration(seconds:8);
  static const _actions = {'sign-in','sign-out','list','detail','create','pair','attest-initial-owner','command','route'};
  @override
  Future<Json> post(String action, Json body, {String? token}) async {
    final origin = _origin;
    if (origin == null) throw const ControlFailure('not_configured');
    if (!_actions.contains(action)) throw const ControlFailure('invalid_request');
    if (token != null && (token.isEmpty || token.length > 2048 ||
        !RegExp(r'^[A-Za-z0-9._~%+=/-]+$').hasMatch(token))) {
      throw const ControlFailure('unauthorized',401);
    }
    try {
      return await _request(origin, action, body, token).timeout(const Duration(seconds:18));
    } on ControlFailure { rethrow; } catch (_) {
      throw const ControlFailure('unavailable');
    }
  }
  Future<Json> _request(Uri origin, String action, Json body, String? token) async {
    final req = await _http.postUrl(origin.resolve('/admin/v1/$action'));
    req.followRedirects=false;
    req.headers.contentType=ContentType.json;
    req.headers.set(HttpHeaders.acceptHeader,'application/json');
    if (token!=null) req.headers.set(HttpHeaders.authorizationHeader,'Bearer $token');
    req.write(jsonEncode(body));
    final res = await req.close();
    final bytes = BytesBuilder(copy:false);
    await for(final chunk in res) {
      if (bytes.length+chunk.length>4*1024*1024) {
        throw const ControlFailure('invalid_response');
      }
      bytes.add(chunk);
    }
    if(res.statusCode>=300&&res.statusCode<400) throw const ControlFailure('invalid_response');
    if(res.headers.contentType?.mimeType!='application/json') throw const ControlFailure('invalid_response');
    final data=jsonMap(jsonDecode(utf8.decode(bytes.takeBytes())));
    if(res.statusCode!=200){
      final error=data['error'];
      throw ControlFailure(error is String?error:'unavailable',res.statusCode);
    }
    return data;
  }
  @override
  void close()=>_http.close(force:true);
}
class ControlSession {
  ControlSession(this.api);
  final ControlClient api;
  String? _token;
  String? email,subject;
  DateTime? _signedAt;
  int _epoch=0;
  bool get authenticated => _token!=null;
  bool get fresh => _signedAt!=null && DateTime.now().difference(_signedAt!)<const Duration(minutes:4);
  Future<void> signIn(String address,String password,{bool sameIdentity=false}) async {
    final epoch=++_epoch;
    final prior=_token;
    final priorSubject=subject,priorEmail=email;
    final result=await api.post('sign-in',{'email':address.trim().toLowerCase(),'password':password});
    final actor=jsonMap(result['actor']),next=result['sessionToken'];
    if(next is! String||next.length>2048||!RegExp(r'^[A-Za-z0-9._~%+=/-]+$').hasMatch(next)||
        actor['subject'] is! String||actor['email']!=address.trim().toLowerCase()) {
      throw const ControlFailure('invalid_response');
    }
    if(epoch!=_epoch || (sameIdentity&&(priorSubject!=actor['subject']||priorEmail!=actor['email']))) {
      try { await api.post('sign-out',{},token:next); } catch (_) {}
      throw const ControlFailure('unauthorized',401);
    }
    _token=next;subject=actor['subject'] as String;email=actor['email'] as String;
    _signedAt=DateTime.now();
    if(prior!=null&&prior!=next){
      try{await api.post('sign-out',{},token:prior);}catch(_){}
    }
  }
  Future<Json> call(String action,Json body) async {
    final token=_token,epoch=_epoch;
    if(token==null)throw const ControlFailure('unauthorized',401);
    try {
      final result=await api.post(action,body,token:token);
      if(epoch!=_epoch)throw const ControlFailure('unauthorized',401);
      return result;
    } on ControlFailure catch(e){
      if(epoch==_epoch&&e.status==401)clear();
      if(epoch==_epoch&&e.code=='reauth_required')_signedAt=null;
      rethrow;
    }
  }
  void clear(){_epoch++;_token=null;email=null;subject=null;_signedAt=null;}
  Future<void> signOut()async{
    final token=_token;clear();
    if(token!=null)await api.post('sign-out',{},token:token);
  }
}
