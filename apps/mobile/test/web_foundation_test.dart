import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/app.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/auth_gate.dart';
import 'package:tando/core/platform/native_channel.dart';
import 'package:tando/core/update_gate.dart';

class _FixtureApi implements AuthApi {
  int calls = 0;

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    calls++;
    throw const AuthFailure('not_configured');
  }
}

class _FixtureStore implements SessionStore {
  int reads = 0;

  @override
  Future<String?> read() async {
    reads++;
    return null;
  }

  @override
  Future<void> write(String token) async {
    throw StateError('Unexpected session write');
  }

  @override
  Future<void> clear() async {}
}

const _handle = 'web.customer1.12345678-1234-4234-8234-123456789abc';

class _RestoreClearApi implements AuthApi {
  bool reachable = false;
  final paths = <String>[];
  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    paths.add(path);
    if (path == '/api/v1/auth/session') {
      if (!reachable) throw const AuthFailure('unavailable');
      return const AuthReply({'session':_handle});
    }
    if (path == '/api/v1/auth/logout') {
      expect(token, _handle);
      return const AuthReply({'ok':true,'outcome':'expired'});
    }
    throw StateError('Unexpected request');
  }
}

class _AbsentCleanupApi implements AuthApi {
  bool reachable = false, cleanupConfirmed = false;
  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    expect(path,'/api/v1/auth/session');
    if(!reachable)throw const AuthFailure('unavailable');
    return AuthReply({'session':null,'offlineCleanupConfirmed':cleanupConfirmed});
  }
}

class _LogoutApi implements AuthApi {
  bool failLogout = true;
  final paths = <String>[];

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    paths.add(path);
    expect(path, '/api/v1/auth/logout');
    expect(token, _handle);
    if (failLogout) throw const AuthFailure('unavailable');
    return const AuthReply({'ok':true,'outcome':'expired'});
  }
}

// Simulates a browser that denies localStorage enumeration and removal.
class _BlockedLogoutStore implements BrowserSessionStore {
  String? handle = browserRestoreHandle;
  String? pending;
  @override
  String? get pendingLogout => pending ?? (throw const AuthFailure('storage'));
  @override
  Future<void> beginLogout(String value) async { pending = value; }
  @override
  Future<void> finishLogout({bool allowUnavailable = false}) async {
    if (!allowUnavailable) throw const AuthFailure('storage');
    pending = null;
  }
  @override
  Future<String?> read() async => handle;
  @override
  Future<void> write(String value) async { handle = value; }
  @override
  Future<void> clear() async { handle = null; }
}

class _BlockedRecoveryApi implements AuthApi {
  bool reachable = false, absent = false, cleanupConfirmed = false;
  String current = _handle;
  final paths = <String>[];
  final logoutTargets = <String?>[];
  static const replacement = 'web.customer1.87654321-4321-4321-8321-cba987654321';
  static const user = {'id':'customer1','email':'customer@example.com','role':'CUSTOMER'};
  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    paths.add(path);
    if (!reachable) throw const AuthFailure('unavailable');
    if (path == '/api/v1/auth/session') {
      return AuthReply({'session':absent?null:current,'offlineCleanupConfirmed':cleanupConfirmed});
    }
    if (path == '/api/v1/auth/logout') {
      logoutTargets.add(token);
      if(token!=current)return const AuthReply({'ok':true,'outcome':'superseded'});
      absent=true;
      return const AuthReply({'ok':true,'outcome':'expired'});
    }
    if (path == '/api/v1/auth/login') {
      return const AuthReply({'user':user},token:replacement);
    }
    if (path == '/api/v1/me') {
      expect(token,replacement);
      return const AuthReply({'user':user},token:replacement);
    }
    throw StateError('Unexpected request');
  }
}

void main() {
  test('platform reports whether custom Android channels are available', () {
    expect(NativeChannel.available, !kIsWeb);
  });

  if (!kIsWeb) return;

  test('browser transport rejects native bearer and native channel fails closed', () async {
    final api = TandoAuthApi();
    expect(supportsNativeAuth(api), isFalse);
    await expectLater(api.call('/api/v1/me', token: 'fixture.signed'),
      throwsA(isA<AuthFailure>().having((e) => e.code, 'code', 'unauthorized')));
    await expectLater(const NativeChannel('vn.tando/auth_session').invokeMethod<String>('read'),
      throwsA(isA<UnsupportedError>()));
    await expectLater(AndroidSessionStore().read(), throwsA(isA<UnsupportedError>()));
    api.close();
  });

  test('browser store only accepts local account handles, not bearer credentials', () async {
    final store = defaultSessionStore() as BrowserSessionStore;
    await store.finishLogout();
    expect(await store.read(), browserRestoreHandle);
    await expectLater(store.write('fixture.signed'), throwsA(isA<AuthFailure>()));
    await expectLater(store.write('web.customer1'), throwsA(isA<AuthFailure>()));
    await expectLater(store.write('$_handle\n'), throwsA(isA<AuthFailure>()));
    expect(browserAccountId(_handle), 'customer1');
    await store.write(_handle);
    expect(await store.read(), _handle);
    await store.beginLogout(_handle);
    await store.clear();
    expect(await store.read(), isNull);
    final reloaded = defaultSessionStore() as BrowserSessionStore;
    expect(reloaded.pendingLogout, _handle);
    await reloaded.finishLogout();
    expect(reloaded.pendingLogout, isNull);
  });

  test('durable logout intents are independent per login generation',()async{
    const replacement='web.customer1.87654321-4321-4321-8321-cba987654321';
    final first=defaultSessionStore() as BrowserSessionStore;
    final next=defaultSessionStore() as BrowserSessionStore;
    await first.beginLogout(_handle);
    await next.beginLogout(replacement);
    try{
      final recovered=defaultSessionStore() as BrowserSessionStore;
      expect(recovered.pendingLogout,_handle);
      await recovered.finishLogout();
      expect(recovered.pendingLogout,replacement);
      await recovered.finishLogout();
      expect(recovered.pendingLogout,isNull);
    }finally{
      await first.finishLogout();
      await next.finishLogout();
    }
  });
  testWidgets('Admin is not available on Web even with injected fixtures',
      (tester) async {
    final api = _FixtureApi();
    final store = _FixtureStore();
    await tester.pumpWidget(TandoApp(channel: AppChannel.admin,
      authApi: api, sessionStore: store));
    expect(find.text('Quản trị chỉ hỗ trợ ứng dụng Android.'), findsOneWidget);
    expect(find.byType(TextFormField), findsNothing);
    expect(api.calls, 0);
    expect(store.reads, 0);
  });

  testWidgets('Customer Web renders the shared login with isolated fixtures',
      (tester) async {
    final api = _FixtureApi();
    final store = _FixtureStore();
    await tester.pumpWidget(TandoApp(channel: AppChannel.customer,
      authApi: api, sessionStore: store, updatesEnabled: true));
    await tester.pumpAndSettle();
    expect(find.byType(TextFormField), findsWidgets);
    expect(store.reads, 1);
    expect(api.calls, 0);
  });

  testWidgets('auth form fits the visible iPhone area even if Flutter keeps its old size',
      (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final api = _FixtureApi();
    final store = _FixtureStore();
    late void Function(double, double) emit;
    bool stopped = false;
    await tester.pumpWidget(MaterialApp(home: AuthGate(admin: false,
      api: api, store: store, builder: (_, _, _, _, _) => const SizedBox.shrink(),
      viewportWatch: (changed) {
        emit = changed;
        return () { stopped = true; };
      })));
    await tester.pumpAndSettle();
    emit(0, 640);
    await tester.pumpAndSettle();
    final password = find.byType(TextFormField).last;
    await tester.ensureVisible(password);
    await tester.enterText(password, 'fixture-password');
    emit(0, 280);
    await tester.pumpAndSettle();
    Finder scroll() => find.ancestor(of: find.byType(TextFormField).first,
      matching: find.byType(SingleChildScrollView)).first;
    expect(tester.getBottomRight(scroll()).dy, lessThanOrEqualTo(280));
    expect(password.hitTestable(), findsOneWidget);
    // Keep email focused while moving the form below it. A subsequent
    // viewport change must scroll back UP, not just reveal fields below.
    emit(0, 220);
    await tester.pumpAndSettle();
    final email = find.byType(TextFormField).first;
    await tester.ensureVisible(email);
    await tester.enterText(email, 'customer@example.invalid');
    await tester.pumpAndSettle();
    final position = Scrollable.of(tester.element(email)).position;
    position.jumpTo(position.maxScrollExtent);
    await tester.pumpAndSettle();
    expect(email.hitTestable(), findsNothing);
    emit(0, 200);
    await tester.pumpAndSettle();
    expect(email.hitTestable(), findsOneWidget);
    emit(0, 280);
    await tester.pumpAndSettle();
    final signup = find.widgetWithText(TextButton, 'Tạo tài khoản');
    await tester.ensureVisible(signup);
    await tester.pumpAndSettle();
    expect(signup.hitTestable(), findsOneWidget);
    await tester.tap(signup);
    await tester.pumpAndSettle();
    expect(find.byType(TextFormField), findsNWidgets(3));
    // Safari may pan the visual viewport while editing; keep the form inside it.
    emit(100, 350);
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(scroll()).dy, greaterThanOrEqualTo(100));
    expect(tester.getBottomRight(scroll()).dy, lessThanOrEqualTo(350));
    final submit = find.widgetWithText(FilledButton, 'Đăng ký');
    await tester.ensureVisible(submit);
    await tester.pumpAndSettle();
    expect(submit.hitTestable(), findsOneWidget);
    final back = find.widgetWithText(TextButton, 'Về đăng nhập');
    await tester.ensureVisible(back);
    await tester.pumpAndSettle();
    await tester.tap(back);
    await tester.pumpAndSettle();
    emit(0, 640);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(api.calls, 0);
    await tester.pumpWidget(const SizedBox.shrink());
    expect(stopped, isTrue);
  });

  testWidgets('pending browser logout blocks session restoration until proxy responds', (tester) async {
    final store = defaultSessionStore() as BrowserSessionStore;
    await store.beginLogout(_handle);
    final api = _LogoutApi();
    try {
      await tester.pumpWidget(TandoApp(channel:AppChannel.customer,authApi:api,sessionStore:store));
      await tester.pumpAndSettle();
      expect(find.byType(TextFormField), findsNothing);
      expect(find.text('Thử lại'), findsOneWidget);
      expect(store.pendingLogout,_handle);
      api.failLogout = false;
      await tester.tap(find.text('Thử lại'));
      await tester.pumpAndSettle();
      expect(find.byType(TextFormField), findsWidgets);
      expect(store.pendingLogout,isNull);
      expect(api.paths,['/api/v1/auth/logout','/api/v1/auth/logout']);
    } finally {
      await store.finishLogout();
    }
  });

  testWidgets('unknown restore cannot report logout or retry against an unknown cookie', (tester) async {
    final store = defaultSessionStore() as BrowserSessionStore;
    await store.finishLogout();
    final api = _RestoreClearApi();
    try {
      await tester.pumpWidget(TandoApp(channel:AppChannel.customer,authApi:api,sessionStore:store));
      await tester.pumpAndSettle();
      expect(find.byType(TextFormField), findsNothing);
      await tester.tap(find.text('Xóa phiên trên thiết bị'));
      await tester.pumpAndSettle();
      expect(store.pendingLogout,browserRestoreHandle);
      expect((defaultSessionStore() as BrowserSessionStore).pendingLogout,browserRestoreHandle);
      expect(find.byType(TextFormField), findsNothing);
      api.reachable = true;
      await tester.tap(find.text('Thử lại'));
      await tester.pumpAndSettle();
      expect(find.byType(TextFormField), findsNothing);
      expect(api.paths,['/api/v1/auth/session','/api/v1/auth/session']);
      await tester.tap(find.text('Xóa phiên trên thiết bị'));
      await tester.pumpAndSettle();
      expect(find.byType(TextFormField), findsWidgets);
      expect(store.pendingLogout,isNull);
      expect(api.paths,['/api/v1/auth/session','/api/v1/auth/session',
        '/api/v1/auth/session','/api/v1/auth/logout']);
    } finally {
      await store.finishLogout();
    }
  });

  testWidgets('explicit device clear requires confirmed orphan cleanup when cookie is absent', (tester) async {
    final store=defaultSessionStore() as BrowserSessionStore;
    await store.finishLogout();
    final api=_AbsentCleanupApi();
    try{
      await tester.pumpWidget(TandoApp(channel:AppChannel.customer,authApi:api,sessionStore:store));
      await tester.pumpAndSettle();
      api.reachable=true;
      await tester.tap(find.text('Xóa phiên trên thiết bị'));
      await tester.pumpAndSettle();
      expect(store.pendingLogout,browserRestoreHandle);
      expect(find.byType(TextFormField),findsNothing);
      api.cleanupConfirmed=true;
      await tester.tap(find.text('Xóa phiên trên thiết bị'));
      await tester.pumpAndSettle();
      expect(store.pendingLogout,isNull);
      expect(find.byType(TextFormField),findsWidgets);
    }finally{
      await store.finishLogout();
    }
  });

  testWidgets('blocked logout storage prevents auto restore but explicit verified clear permits fresh login', (tester) async {
    final store = _BlockedLogoutStore(), api = _BlockedRecoveryApi();
    await tester.pumpWidget(MaterialApp(home:AuthGate(admin:false,api:api,store:store,
      builder:(account,token,api,logout,onError)=>Text(account.id))));
    await tester.pumpAndSettle();
    expect(find.byType(TextFormField),findsNothing);
    expect(api.paths,isEmpty);
    await tester.tap(find.text('Thử lại'));
    await tester.pumpAndSettle();
    expect(api.paths,isEmpty);
    await tester.tap(find.text('Xóa phiên trên thiết bị'));
    await tester.pumpAndSettle();
    expect(store.pending,browserRestoreHandle);
    expect(find.byType(TextFormField),findsNothing);
    api.reachable=true;
    await tester.tap(find.text('Thử lại'));
    await tester.pumpAndSettle();
    expect(api.paths,['/api/v1/auth/session']);
    await tester.tap(find.text('Xóa phiên trên thiết bị'));
    await tester.pumpAndSettle();
    expect(store.pending,isNull);
    expect(find.widgetWithText(FilledButton,'Đăng nhập'),findsOneWidget);
    await tester.enterText(find.byType(TextFormField).first,'customer@example.com');
    await tester.enterText(find.byType(TextFormField).last,'fixture-password');
    final submit=find.widgetWithText(FilledButton,'Đăng nhập');
    await tester.ensureVisible(submit);
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(find.text('customer1'),findsOneWidget);
    expect(store.handle,_BlockedRecoveryApi.replacement);
    expect(api.paths,['/api/v1/auth/session','/api/v1/auth/session','/api/v1/auth/logout',
      '/api/v1/auth/login','/api/v1/me']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('blocked logout storage still requires confirmed orphan cleanup', (tester) async {
    final store = _BlockedLogoutStore();
    final api = _BlockedRecoveryApi()..reachable=true..absent=true;
    await tester.pumpWidget(MaterialApp(home:AuthGate(admin:false,api:api,store:store,
      builder:(account,token,api,logout,onError)=>Text(account.id))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Xóa phiên trên thiết bị'));
    await tester.pumpAndSettle();
    expect(find.byType(TextFormField),findsNothing);
    expect(store.pending,browserRestoreHandle);
    api.cleanupConfirmed=true;
    await tester.tap(find.text('Xóa phiên trên thiết bị'));
    await tester.pumpAndSettle();
    expect(store.pending,isNull);
    expect(find.widgetWithText(FilledButton,'Đăng nhập'),findsOneWidget);
    expect(api.paths,['/api/v1/auth/session','/api/v1/auth/session']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('explicit device clear selects current cookie instead of unremovable old intent', (tester) async {
    final store = _BlockedLogoutStore()..pending=_handle;
    final api = _BlockedRecoveryApi()..reachable=true..current=_BlockedRecoveryApi.replacement;
    await tester.pumpWidget(MaterialApp(home:AuthGate(admin:false,api:api,store:store,
      builder:(account,token,api,logout,onError)=>Text(account.id))));
    await tester.pumpAndSettle();
    expect(find.byType(TextFormField),findsNothing);
    expect(api.logoutTargets,[_handle]);
    await tester.tap(find.text('Xóa phiên trên thiết bị'));
    await tester.pumpAndSettle();
    expect(api.logoutTargets,[_handle,_BlockedRecoveryApi.replacement]);
    expect(api.paths,['/api/v1/auth/logout','/api/v1/auth/session','/api/v1/auth/logout']);
    expect(api.absent,isTrue);
    expect(find.widgetWithText(FilledButton,'Đăng nhập'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Web cannot enable the APK update gate', (tester) async {
    await tester.pumpWidget(MaterialApp(home: UpdateGate(enabled: true,
      builder: (context, check) {
        expect(check, isNull);
        return const Text('Browser shell');
      })));
    expect(find.text('Browser shell'), findsOneWidget);
  });
}
