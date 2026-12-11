import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/auth_gate.dart';

class _Store implements SessionStore {
  String? token;
  int writes = 0;
  @override
  Future<String?> read() async => token;
  @override
  Future<void> write(String value) async { writes++; token = value; }
  @override
  Future<void> clear() async { token = null; }
}

class _BrowserStore extends _Store implements BrowserSessionStore {
  String? _pending;
  @override
  String? get pendingLogout => _pending;
  @override
  Future<void> beginLogout(String handle) async { _pending = handle; }
  @override
  Future<void> finishLogout({bool allowUnavailable = false}) async { _pending = null; }
}

class _Api implements AuthApi {
  _Api(this.role, this.initial, this.checks);
  final String role, initial;
  final List<Object> checks;
  int logins = 0;
  final checked = <String?>[], revoked = <String?>[];
  Map<String,dynamic> user({String id = 'customer1'}) =>
    {'user': {'id':id, 'email':'fixture@example.invalid', 'role':role}};
  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String,Object?>? body, String? token}) async {
    if (path == '/api/v1/auth/login' || path == '/api/v1/auth/admin-login') {
      expect(path,role=='ADMIN'?'/api/v1/auth/admin-login':'/api/v1/auth/login');
      logins++;
      expect(method, 'POST');
      return AuthReply(user(), token: initial);
    }
    if (path == '/api/v1/auth/logout') {
      revoked.add(token);
      return const AuthReply({'ok':true, 'outcome':'expired'});
    }
    expect(path, role == 'ADMIN' ? '/api/v1/admin/session' : '/api/v1/me');
    expect(method, 'GET');
    checked.add(token);
    final next = checks.removeAt(0);
    if (next is AuthFailure) throw next;
    return next as AuthReply;
  }
}

Future<void> _login(WidgetTester tester, _Api api, _Store store) async {
  await tester.pumpWidget(MaterialApp(home: AuthGate(admin: api.role == 'ADMIN',
    api: api, store: store, builder: (_, _, _, _, _) => const Text('Confirmed session'))));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextFormField).first, 'fixture@example.invalid');
  await tester.enterText(find.byType(TextFormField).last, 'test-password');
  final submit = find.widgetWithText(FilledButton, 'Đăng nhập');
  await tester.ensureVisible(submit);
  await tester.tap(submit);
  await tester.pumpAndSettle();
}

void main() {
  for (final role in ['CUSTOMER','ADMIN']) {
    testWidgets('one password POST, retry live confirmation with native renewal: $role', (tester) async {
      final store = _Store();
      final api = _Api(role, 'first.signed', []);
      api.checks.addAll([const AuthFailure('service_unavailable',503,'renewed.signed'),
        AuthReply(api.user(), token:'confirmed.signed')]);
      await _login(tester, api, store);
      expect(api.logins, 1);
      expect(api.checked, ['first.signed','renewed.signed']);
      expect(api.revoked, isEmpty);
      expect(store.token,'confirmed.signed');
      expect(store.writes,1);
      expect(find.text('Confirmed session'),findsOneWidget);
    });
  }
  testWidgets('browser retry stays bound to the same login generation', (tester) async {
    const handle = 'web.customer1.12345678-1234-4234-8234-123456789abc';
    final store = _BrowserStore();
    final api = _Api('CUSTOMER',handle,[]);
    api.checks.addAll([const AuthFailure('unavailable',503), AuthReply(api.user(),token:handle)]);
    await _login(tester,api,store);
    expect(api.logins,1);
    expect(api.checked,[handle,handle]);
    expect(store.token,handle);
    expect(api.revoked,isEmpty);
    expect(find.text('Confirmed session'),findsOneWidget);
  });
  for (final denied in [const AuthFailure('unauthorized',401),
      const AuthFailure('wrong_role',403),const AuthFailure('try_later',429),
      const AuthFailure('invalid_response')]) {
    testWidgets('no automatic retry on ${denied.code}', (tester) async {
      final store = _Store();
      final api = _Api('CUSTOMER','first.signed',[denied]);
      await _login(tester,api,store);
      expect(api.logins,1);
      expect(api.checked,['first.signed']);
      expect(api.revoked,['first.signed']);
      expect(store.writes,0);
      expect(find.text('Confirmed session'),findsNothing);
    });
  }
  testWidgets('persistent outage stops after two checks and revokes latest candidate', (tester) async {
    final store = _Store();
    final api = _Api('CUSTOMER','first.signed',[
      const AuthFailure('unavailable',503),
      const AuthFailure('auth_unavailable',503,'last.signed')]);
    await _login(tester,api,store);
    expect(api.logins,1);
    expect(api.checked,['first.signed','first.signed']);
    expect(api.revoked,['last.signed']);
    expect(store.writes,0);
    expect(find.text('Confirmed session'),findsNothing);
  });
  testWidgets('different confirmed account never unlocks or persists', (tester) async {
    final store = _Store();
    final api = _Api('CUSTOMER','first.signed',[]);
    api.checks.add(AuthReply(api.user(id:'other'),token:'renewed.signed'));
    await _login(tester,api,store);
    expect(api.logins,1);
    expect(api.checked,['first.signed']);
    expect(api.revoked,['renewed.signed']);
    expect(store.writes,0);
    expect(find.text('Confirmed session'),findsNothing);
  });
}
