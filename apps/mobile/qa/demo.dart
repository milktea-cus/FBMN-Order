import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:tando/core/app.dart';
import 'package:tando/core/auth_api.dart';

// Separate QA entrypoint dependency. Production main files never import it.
// All fixtures are synthetic and live only in memory.
const demoEmail = 'qa@tando.invalid';
const demoPassword = 'TandoQA123';
const demoOtp = '123456';

class OfflineStore implements SessionStore {
  String? _token;
  @override
  Future<String?> read() async => _token;
  @override
  Future<void> write(String token) async { _token = token; }
  @override
  Future<void> clear() async { _token = null; }
}

class OfflineApi implements AuthApi {
  OfflineApi(this.channel);
  final AppChannel channel;
  String _email = demoEmail;
  String _password = demoPassword;
  bool _verified = true;
  bool _signedIn = false;
  int _sequence = 1;
  final Map<String, dynamic> _profile = {
    'name': 'Khách hàng mẫu',
    'storeName': 'Cửa hàng mẫu Tân Đô',
    'phone': '0000000000',
  };
  Map<String, dynamic>? _invoice;
  final List<Map<String, dynamic>> _addresses = [
    {'id': 'demo-0', 'label': 'Địa chỉ mẫu', 'recipient': 'Người nhận mẫu',
      'phone': '0000000000', 'address': 'Địa chỉ minh họa — không giao hàng thật'},
  ];

  bool get _admin => channel == AppChannel.admin;
  String get _role => _admin ? 'ADMIN' : 'CUSTOMER';
  static const _token = 'offline.qa.session';

  AuthReply _user({bool login = false}) => AuthReply({
    'user': {'id': 'offline-demo', 'email': _email, 'role': _role},
  }, token: login ? _token : null);

  static const _ok = AuthReply({'ok': true});

  void _require(bool allowed, [String code = 'invalid_field', int status = 400]) {
    if (!allowed) throw AuthFailure(code, status);
  }

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
    Map<String, Object?>? body, String? token}) async {
    final email = (body?['email'] as String?)?.trim().toLowerCase();
    final password = body?['password'] as String?;
    if (path.startsWith('/api/v1/auth/') && method == 'POST') {
      switch (path) {
        case '/api/v1/auth/login':
        case '/api/v1/auth/admin-login':
          _require((path == '/api/v1/auth/admin-login') == _admin, 'wrong_role', 403);
          _require(email == _email && password == _password, 'auth_rejected', 401);
          _require(_verified, 'email_not_verified', 403);
          _signedIn = true;
          return _user(login: true);
        case '/api/v1/auth/signup':
          _require(!_admin, 'forbidden', 403);
          _require(email != null && email.endsWith('.invalid') &&
              password != null && password.length >= 8);
          _email = email!;
          _password = password!;
          _verified = false;
          _signedIn = false;
          _profile['name'] = body?['name'] ?? 'Khách hàng mẫu';
          return _ok;
        case '/api/v1/auth/resend-verification':
        case '/api/v1/auth/forgot-password':
          _require(email == _email);
          return _ok;
        case '/api/v1/auth/verify-email':
          _require(email == _email && body?['otp'] == demoOtp, 'invalid_otp');
          _verified = true;
          return _ok;
        case '/api/v1/auth/reset-password':
          _require(email == _email && body?['otp'] == demoOtp &&
              password != null && password.length >= 8, 'invalid_otp');
          _password = password!;
          _signedIn = false;
          return _ok;
        case '/api/v1/auth/logout':
          _signedIn = false;
          return _ok;
        default:
          throw const AuthFailure('invalid_response', 404);
      }
    }
    _require(_signedIn && token == _token, 'unauthorized', 401);
    if (method == 'GET' && path == '/api/v1/me') return _user();
    if (method == 'GET' && path == '/api/v1/admin/session') {
      _require(_admin, 'forbidden', 403);
      return _user();
    }
    if (path == '/api/v1/me/notifications' || path == '/api/v1/me/notifications/search') {
      return const AuthReply({'notifications': [], 'unread': 0, 'nextOffset': null});
    }
    if (_admin && path == '/api/v1/admin/reports/sales') {
      return const AuthReply({'totalVnd':'0','lineTotalVnd':'0','groupedTotalVnd':'0','reconciled':true,'completedOrders':0,'rows':[],'nextOffset':null,'from':'2026-12-01T00:00:00Z','to':'2027-01-01T00:00:00Z'});
    }
    if (_admin && path == '/api/v1/admin/customers/search') {
      return const AuthReply({'customers': [], 'nextOffset': null});
    }
    if (_admin && path == '/api/v1/admin/orders/search') {
      return const AuthReply({'orders': [], 'newCount': 0, 'nextOffset': null});
    }
    final catalogPrefix = _admin ? '/api/v1/admin/catalog' : '/api/v1/catalog';
    if (path == '$catalogPrefix/groups' && method == 'GET') {
      return const AuthReply({'groups': []});
    }
    if (path == '$catalogPrefix/products/search' && method == 'POST') {
      return const AuthReply({'products': [], 'nextOffset': null});
    }
    _require(!_admin, 'forbidden', 403);
    if (path == '/api/v1/me/home' && method == 'GET') {
      return AuthReply({'revision': null, 'serverTime': DateTime.fromMillisecondsSinceEpoch(DateTime.now().millisecondsSinceEpoch, isUtc: true).toIso8601String(),
        'refreshAfterSeconds': 15, 'nextChangeAt': null, 'blocks': [], 'heroSlideSeconds': 5,
        'banners': [], 'promotions': [], 'featuredProducts': [], 'featuredCategories': [], 'popup': null});
    }
    if (path == '/api/v1/me/orders/search' && method == 'POST') {
      return const AuthReply({'orders': [], 'nextOffset': null});
    }
    if (path == '/api/v1/me/orders/purchased-products' && method == 'POST') {
      return const AuthReply({'products': [], 'nextOffset': null});
    }
    if (path == '/api/v1/me/contact' && method == 'GET') return const AuthReply({'phone': ''});
    if (path == '/api/v1/me/invoice') {
      if (method == 'PUT') {
        _invoice = Map<String, dynamic>.of(body ?? {});
        return _ok;
      }
      if (method == 'GET') return AuthReply({'invoice': _invoice});
    }
    if (path == '/api/v1/me/address-locations' && method == 'GET') {
      return AuthReply({'locations': [
        for (final address in _addresses)
          if (address['latitude'] != null && address['longitude'] != null)
            {'addressId': address['id'], 'latitude': address['latitude'], 'longitude': address['longitude']},
      ]});
    }
    if (path == '/api/v1/me/profile') {
      if (method == 'PATCH') {
        for (final key in ['name', 'storeName', 'phone']) {
          final value = body?[key];
          _require(value is String);
          _profile[key] = value;
        }
        return _ok;
      }
      if (method == 'GET') return AuthReply({'profile': Map<String, dynamic>.of(_profile)});
    }
    if (path == '/api/v1/me/addresses' && method == 'GET') {
      return AuthReply({'addresses': _addresses.map(Map<String, dynamic>.of).toList()});
    }
    if (path == '/api/v1/me/addresses' && method == 'POST') {
      final id = 'demo-$_sequence';
      _sequence++;
      _addresses.add(_address(id, body));
      return _ok;
    }
    const prefix = '/api/v1/me/addresses/';
    if (path.startsWith(prefix)) {
      final id = path.substring(prefix.length);
      final index = _addresses.indexWhere((item) => item['id'] == id);
      _require(index >= 0, 'not_found', 404);
      if (method == 'PUT') {
        _addresses[index] = _address(id, body);
        return _ok;
      }
      if (method == 'DELETE') {
        _addresses.removeAt(index);
        return _ok;
      }
    }
    throw const AuthFailure('invalid_response', 404);
  }

  Map<String, dynamic> _address(String id, Map<String, Object?>? body) {
    final result = <String, dynamic>{'id': id};
    for (final key in ['label', 'recipient', 'phone', 'address']) {
      final value = body?[key];
      _require(value is String && value.isNotEmpty);
      result[key] = value;
    }
    for (final key in ['latitude', 'longitude']) {
      if (body?.containsKey(key) == true) result[key] = body?[key];
    }
    return result;
  }
}

Widget offlineApp(AppChannel channel) {
  // A mis-targeted release build must never run the offline fixture.
  if (!kDebugMode) {
    return const MaterialApp(home: Scaffold(body: Center(child: Text('QA chỉ chạy ở bản kiểm thử.'))));
  }
  return TandoApp(
    channel: channel,
    authApi: OfflineApi(channel),
    sessionStore: OfflineStore(),
    updatesEnabled: false,
    appBuilder: (context, child) => Column(
      children: [
        Material(
          color: const Color(0xFFFFE3A3),
          child: SafeArea(
            bottom: false,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              child: Text(
                'KIỂM THỬ OFFLINE — Không gửi dữ liệu thật\n'
                'Email: $demoEmail • Mật khẩu: $demoPassword\n'
                'OTP mẫu: $demoOtp • Chỉ dùng dữ liệu giả',
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 11, color: Color(0xFF4A3100)),
              ),
            ),
          ),
        ),
        Expanded(child: child ?? const SizedBox.shrink()),
      ],
    ),
  );
}
