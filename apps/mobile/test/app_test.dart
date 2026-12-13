import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/app.dart';
import 'package:tando/core/account_panel.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/auth_gate.dart';
import 'package:tando/core/glass_surface.dart';
import 'package:tando/core/count_badge.dart';
import 'package:tando/core/notification_panel.dart';
import 'package:tando/core/ordering_panel.dart';

class FakeStore implements SessionStore {
  FakeStore([this.token]);
  String? token;
  int clears = 0;
  bool clearFails = false;
  @override
  Future<String?> read() async => token;
  @override
  Future<void> write(String value) async { token = value; }
  @override
  Future<void> clear() async {
    clears++;
    if (clearFails) throw const AuthFailure('storage');
    token = null;
  }
}

class FakeApi implements AuthApi {
  FakeApi(this.role);
  String role;
  bool offline = false;
  bool expired = false;
  int expiredRejections = 0;
  final sessionTokens = <String?>[];
  bool logoutFails = false;
  final calls = <String>[];
  AuthReply get user => AuthReply({'user': {'id': 'one', 'email': 'test@example.invalid', 'role': role}});
  @override
  Future<AuthReply> call(String path, {String method = 'GET', Map<String, Object?>? body, String? token}) async {
    calls.add('$method $path');
    if (path.endsWith('/logout')) {
      if (logoutFails) throw const AuthFailure('unavailable', 503);
      return const AuthReply({'ok': true});
    }
    if (offline) throw const AuthFailure('unavailable', 503);
    if (path.endsWith('/login') || path.endsWith('/admin-login')) {
      expect(body?.containsKey('role'), isFalse);
      return AuthReply(user.data, token: 'test.signed');
    }
    if (path == '/api/v1/me' || path.endsWith('/admin/session')) {
      // Record credentials instead of calling the test framework matcher from
      // a lifecycle observer's asynchronous callback. The gate catches thrown
      // objects, including test matcher failures, as recoverable errors.
      sessionTokens.add(token);
      if (expired) {
        expiredRejections++;
        throw const AuthFailure('unauthorized', 401);
      }
      if (token != 'test.signed') throw const AuthFailure('unauthorized', 401);
      return user;
    }
    if (path == '/api/v1/me/npp-branding') {
      return const AuthReply({'revision':0,'shortName':'','logoKey':null});
    }
    if (path == '/api/v1/me/home') {
      return const AuthReply({'revision': null, 'serverTime': '2026-12-02T00:00:00.000Z',
        'refreshAfterSeconds': 15, 'nextChangeAt': null, 'blocks': [], 'heroSlideSeconds': 5,
        'banners': [], 'promotions': [], 'featuredProducts': [], 'featuredCategories': [], 'popup': null});
    }
    if (path == '/api/v1/me/cart') return const AuthReply({'cart': {'version': null, 'lines': [], 'totalVnd': 0}});
    if (path == '/api/v1/me/orders/search') return const AuthReply({'orders': [], 'nextOffset': null});
    if (path == '/api/v1/me/orders/purchased-products') return const AuthReply({'products': [], 'nextOffset': null});
    if (path == '/api/v1/admin/settings/contact') {
      return const AuthReply({'phone':'0900000000'});
    }
    if (path.endsWith('/profile')) {
      expect(token, 'test.signed');
      return const AuthReply({'profile': {'name': 'Khách thử', 'storeName': 'Cửa hàng thử', 'phone': '000'}});
    }
    if (path.endsWith('/invoice')) {
      return const AuthReply({'invoice': null});
    }
    if (path.endsWith('/address-locations')) {
      return const AuthReply({'locations': []});
    }
    if (path == '/api/v1/me/notifications' || path == '/api/v1/me/notifications/search') {
      return const AuthReply({'notifications': [], 'unread': 0, 'nextOffset': null});
    }
    if (path == '/api/v1/admin/reports/sales') {
      return const AuthReply({'totalVnd':'0','lineTotalVnd':'0','groupedTotalVnd':'0','reconciled':true,'completedOrders':0,'rows':[],'nextOffset':null,'from':'2026-12-01T00:00:00Z','to':'2027-01-01T00:00:00Z'});
    }
    if (path == '/api/v1/admin/customers/search') {
      return const AuthReply({'customers': [], 'nextOffset': null});
    }
    if (path == '/api/v1/admin/orders/search') {
      return const AuthReply({'orders': [], 'newCount': 0, 'nextOffset': null});
    }
    if (path.endsWith('/catalog/groups')) {
      return const AuthReply({'groups': []});
    }
    if (path.endsWith('/catalog/products/search')) {
      return const AuthReply({'products': [], 'nextOffset': null});
    }
    if (path.endsWith('/catalog/search-index')) {
      return const AuthReply({'products': [], 'nextCursor': null});
    }
    if (path.endsWith('/addresses')) {
      expect(token, 'test.signed');
      return const AuthReply({'addresses': []});
    }
    expect(body?.containsKey('role'), isFalse);
    return const AuthReply({'ok': true});
  }
}

class PriceApprovalApi extends FakeApi {
  PriceApprovalApi():super('CUSTOMER');
  bool approved=false;
  int revision=0, cartReads=0, orderReads=0;
  Map<String,Object?> get access=>{'canViewPrice':approved,'priceAccessRevision':revision};
  @override
  AuthReply get user=>AuthReply({'user':{'id':'one','email':'test@example.invalid','role':role,...access}});
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(path=='/api/v1/me/cart'){
      cartReads++;
      if(!approved)throw const AuthFailure('price_approval_required',403);
    }
    if(path=='/api/v1/me/orders/notification-order'){
      orderReads++;
      return const AuthReply({'order':{'id':'notification-order','code':'NOTIFIED-ORDER',
        'status':'COMPLETED','recipient':'Fixture','phone':'000','address':'Fixture',
        'items':[],'totalVnd':12000}});
    }
    final reply=await super.call(path,method:method,body:body,token:token);
    if(path=='/api/v1/me/home'||path.startsWith('/api/v1/catalog/')){
      return AuthReply({...reply.data,...access},token:reply.token);
    }
    return reply;
  }
}

class BadgeCartApi extends FakeApi {
  BadgeCartApi() : super('CUSTOMER');
  int quantity = 2, cartReads = 0, cartWrites = 0;
  static const product = {'id':'p','groupId':'g','groupName':'Siro','name':'Hàng thử badge',
    'sku':'BADGE','unit':'Chai','active':true,'hasVariants':false,'imageKey':null,
    'priceVnd':12000,'minPriceVnd':12000,'maxPriceVnd':12000};
  AuthReply cart() => AuthReply({'cart':{'version':'v','totalVnd':12000*quantity,'lines':[
    if(quantity>0){'productId':'p','variantId':null,'quantity':quantity,'name':'Hàng thử badge',
      'sku':'BADGE','unit':'Chai','available':true,'unitPriceVnd':12000}
  ]}});
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(path=='/api/v1/me/cart'){
      if(method=='GET'){cartReads++;return cart();}
      cartWrites++;
      final items=body!['items'] as List;
      quantity=items.isEmpty?0:(items.single as Map)['quantity'] as int;
      return cart();
    }
    if(path=='/api/v1/catalog/groups')return const AuthReply({'groups':[{'id':'g','name':'Siro','active':true}]});
    if(path=='/api/v1/catalog/products/search')return const AuthReply({'products':[product],'nextOffset':null});
    return super.call(path,method:method,body:body,token:token);
  }
}

// Exercise the native cleanup branch without performing real network I/O.
class NativeLogoutApi extends TandoAuthApi {
  final fixture = FakeApi('CUSTOMER');
  final FakeStore store;
  NativeLogoutApi(this.store, {this.revokeFails = false});
  final bool revokeFails;
  final deviceTokens = <String?>[];
  final logoutTokens = <String?>[];
  final clearedAtRevoke = <bool>[];

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    if (path == '/api/v1/me/devices/revoke') {
      clearedAtRevoke.add(store.token == null);
      deviceTokens.add(token);
      if (revokeFails) throw const AuthFailure('invalid_field', 400, 'rotated.signed');
      return const AuthReply({'ok': true}, token: 'rotated.signed');
    }
    if (path == '/api/v1/auth/logout') {
      logoutTokens.add(token);
      return const AuthReply({'ok': true});
    }
    return fixture.call(path, method: method, body: body, token: token);
  }
}

class LateLogoutApi extends FakeApi {
  LateLogoutApi() : super('CUSTOMER');
  final lateReply = Completer<AuthReply>();
  final logoutTokens = <String?>[];
  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) async {
    if (path == '/api/v1/me/notifications') return lateReply.future;
    if (path == '/api/v1/auth/logout') {
      logoutTokens.add(token);
      return const AuthReply({'ok': true});
    }
    return super.call(path,method:method,body:body,token:token);
  }
}

Future<void> open(WidgetTester tester, AppChannel channel, AuthApi api, FakeStore store) async {
  await tester.pumpWidget(TandoApp(channel: channel, authApi: api, sessionStore: store, updatesEnabled: false));
  await tester.pumpAndSettle();
}

Future<void> tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

Future<void> logoutCustomer(WidgetTester tester) async {
  await tap(tester, find.text('Tài khoản'));
  final account = find.byType(AccountPanel);
  final scrollable = find.descendant(of: account, matching: find.byType(Scrollable)).first;
  final logout = find.descendant(of: account, matching: find.widgetWithText(ListTile, 'Đăng xuất'));
  await tester.scrollUntilVisible(logout, 200, scrollable: scrollable);
  // scrollUntilVisible can leave a newly laid-out tile at the viewport edge.
  // Settle the scroll before hit-testing, then center it as far as possible.
  await tester.pumpAndSettle();
  await Scrollable.ensureVisible(tester.element(logout), alignment: 0.5);
  await tester.pumpAndSettle();
  expect(logout.hitTestable(), findsOneWidget);
  await tester.tap(logout.hitTestable());
  await tester.pumpAndSettle();
}

Future<void> login(WidgetTester tester) async {
  await tester.enterText(find.byType(TextFormField).at(0), 'test@example.invalid');
  await tester.enterText(find.byType(TextFormField).at(1), 'test-password');
  await tap(tester, find.widgetWithText(FilledButton, 'Đăng nhập'));
}


// Flutter synthesizes these intermediate states on Android. Driving the
// binding directly must follow the same state machine.
void backgroundAndResume(WidgetTester tester) {
  for (final state in [
    AppLifecycleState.inactive,
    AppLifecycleState.hidden,
    AppLifecycleState.paused,
    AppLifecycleState.hidden,
    AppLifecycleState.inactive,
    AppLifecycleState.resumed,
  ]) {
    tester.binding.handleAppLifecycleStateChanged(state);
  }
}

void main() {
  testWidgets('pending price approval keeps bottom navigation stable across denial and approval changes',(tester)async{
    final api=PriceApprovalApi(),store=FakeStore('test.signed');
    await open(tester,AppChannel.customer,api,store);
    final session=tester.widget<CartBadgeButton>(find.byType(CartBadgeButton)).session;
    int selected()=>tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex;
    expect(session.canViewPrice,isFalse);
    expect(api.cartReads,0);
    await tap(tester,find.text('Sản phẩm'));
    expect(selected(),1);
    await expectLater(session.call('/api/v1/me/cart',token:session.handle),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','price_approval_required')));
    await session.call('/api/v1/me/home',token:session.handle);
    await tester.pumpAndSettle();
    expect(selected(),1);
    expect(session.priceAccessViewEpoch,0);
    expect(api.cartReads,1);
    api.approved=true;api.revision=1;
    await session.call('/api/v1/me/home',token:session.handle);
    await tester.pumpAndSettle();
    expect(session.canViewPrice,isTrue);
    expect(selected(),1);
    await tap(tester,find.text('Đặt nhanh'));
    expect(selected(),2);
    api.approved=false;api.revision=2;
    // Force a live cart read instead of a previously approved cached result.
    session.invalidateReads({ReadDomain.cart},notify:false);
    await expectLater(session.call('/api/v1/me/cart',token:session.handle),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','price_approval_required')));
    await session.call('/api/v1/me/home',token:session.handle);
    await tester.pumpAndSettle();
    expect(session.canViewPrice,isFalse);
    expect(session.priceAccessViewEpoch,2);
    expect(selected(),2);
    await tap(tester,find.text('Đơn hàng'));
    expect(selected(),3);
    await tap(tester,find.text('Tài khoản'));
    expect(selected(),4);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a consumed order notification does not reopen after a permission remount',(tester)async{
    final api=PriceApprovalApi(),store=FakeStore('test.signed');
    await open(tester,AppChannel.customer,api,store);
    final session=tester.widget<CartBadgeButton>(find.byType(CartBadgeButton)).session;
    void notifyOrder()=>tester.widget<NotificationBell>(find.byType(NotificationBell)).openOrder('notification-order');
    notifyOrder();
    await tester.pumpAndSettle();
    expect(find.text('NOTIFIED-ORDER'),findsOneWidget);
    expect(api.orderReads,1);
    await tap(tester,find.widgetWithText(TextButton,'Đóng'));
    expect(find.text('NOTIFIED-ORDER'),findsNothing);
    api.approved=true;api.revision=1;
    await session.call('/api/v1/me/home',token:session.handle);
    await tester.pumpAndSettle();
    expect(tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex,3);
    expect(find.text('NOTIFIED-ORDER'),findsNothing);
    expect(api.orderReads,1);
    // An explicit new notification of the same order still opens normally.
    notifyOrder();
    await tester.pumpAndSettle();
    expect(find.text('NOTIFIED-ORDER'),findsOneWidget);
    await tap(tester,find.widgetWithText(TextButton,'Đóng'));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('customer tabs retain draft and reuse fresh shared product queries',(tester)async{
    final api=FakeApi('CUSTOMER'),store=FakeStore('test.signed');
    await open(tester,AppChannel.customer,api,store);
    await tap(tester,find.text('Sản phẩm'));
    int searches()=>api.calls.where((x)=>x=='POST /api/v1/catalog/products/search').length;
    expect(searches(),1);
    await tester.enterText(find.byType(TextField),'Bản nháp');
    await tap(tester,find.text('Đặt nhanh'));
    expect(searches(),1);
    await tap(tester,find.text('Sản phẩm'));
    expect(find.text('Bản nháp'),findsOneWidget);
    await tester.pump(const Duration(milliseconds:250));
    await tester.pumpAndSettle();
    expect(searches(),1);
    expect(api.calls.where((x)=>x=='POST /api/v1/catalog/search-index').length,1);
  });
  TestWidgetsFlutterBinding.ensureInitialized();
  const ui = MethodChannel('vn.tando/ui');
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ui, (_) async => null);
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ui, null);
  });
  for (final channel in AppChannel.values) {
    testWidgets('channel logo is consistent before and after login: $channel', (tester) async {
      final admin = channel == AppChannel.admin;
      final expected = admin ? 'assets/branding/admin.webp' : 'assets/branding/customer.webp';
      final api = FakeApi(admin ? 'ADMIN' : 'CUSTOMER');
      await open(tester, channel, api, FakeStore());
      final logo = find.byKey(const ValueKey('tando-brand-logo'));
      final backdrop = find.byType(LoginBackdrop);
      expect(backdrop, findsOneWidget);
      expect(tester.widget<LoginBackdrop>(backdrop).admin, admin);
      final photo = find.descendant(of: backdrop, matching: find.byType(Image));
      if (admin) {
        expect(photo, findsNothing);
      } else {
        expect(photo, findsOneWidget);
        expect((tester.widget<Image>(photo).image as AssetImage).assetName, LoginBackdrop.asset(admin));
        final imageBytes = await rootBundle.load(LoginBackdrop.asset(admin));
        expect(imageBytes.lengthInBytes, greaterThan(1000));
      }
      expect(logo, findsOneWidget);
      expect((tester.widget<Image>(logo).image as AssetImage).assetName, expected);
      if (admin) {
        expect(tester.getSize(logo).width, greaterThanOrEqualTo(180));
        expect(find.descendant(of: find.byType(AppBar), matching: find.text('FBMN Sales')), findsNothing);
      }
      await login(tester);
      expect(find.byType(LoginBackdrop), findsNothing);
      expect(find.byType(NavigationBar), findsOneWidget);
      expect(find.ancestor(of: find.byType(NavigationBar), matching: find.byType(GlassSurface)),
        findsOneWidget);
      expect(logo, findsOneWidget);
      expect((tester.widget<Image>(logo).image as AssetImage).assetName, expected);
      if (admin) {
        expect(tester.getSize(logo).width, greaterThanOrEqualTo(140));
        expect(find.descendant(of: find.byType(AppBar), matching: find.text('FBMN Sales')), findsNothing);
      }
    });
  }

  testWidgets('password is hidden by default, can be shown and hides again on mode changes', (tester) async {
    await open(tester,AppChannel.customer,FakeApi('CUSTOMER'),FakeStore());
    Finder password() => find.byWidgetPredicate((w) => w is TextField &&
      w.decoration?.labelText == 'Mật khẩu');
    expect(password(),findsOneWidget);
    expect(tester.widget<TextField>(password()).obscureText,isTrue);
    await tester.enterText(password(),'test-password');
    await tap(tester,find.byTooltip('Hiện mật khẩu'));
    expect(tester.widget<TextField>(password()).obscureText,isFalse);
    expect(tester.widget<TextField>(password()).controller!.text,'test-password');
    await tap(tester,find.byTooltip('Ẩn mật khẩu'));
    expect(tester.widget<TextField>(password()).obscureText,isTrue);
    await tap(tester,find.byTooltip('Hiện mật khẩu'));
    await tap(tester,find.widgetWithText(FilledButton,'Đăng nhập'));
    expect(find.text('Email không hợp lệ'),findsOneWidget);
    expect(tester.widget<TextField>(password()).obscureText,isTrue);
    await tap(tester,find.byTooltip('Hiện mật khẩu'));
    await tap(tester,find.text('Tạo tài khoản'));
    expect(tester.widget<TextField>(password()).obscureText,isTrue);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final channel in AppChannel.values) {
    testWidgets('revealed password cannot be selected and is masked on focus loss: $channel', (tester) async {
      final api = FakeApi(channel == AppChannel.admin ? 'ADMIN' : 'CUSTOMER');
      await open(tester, channel, api, FakeStore());
      final password = find.byWidgetPredicate((w) => w is TextField &&
        w.decoration?.labelText == 'Mật khẩu');
      TextField field() => tester.widget<TextField>(password);
      await tester.enterText(password, 'test-password');
      expect(field().enableInteractiveSelection, isTrue);
      await tap(tester, find.byTooltip('Hiện mật khẩu'));
      expect(field().obscureText, isFalse);
      expect(field().enableInteractiveSelection, isFalse);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      expect(field().obscureText, isTrue);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(field().controller!.text, 'test-password');
      expect(field().enableInteractiveSelection, isTrue);
      await tap(tester, find.byTooltip('Hiện mật khẩu'));
      backgroundAndResume(tester);
      await tester.pumpAndSettle();
      expect(field().obscureText, isTrue);
      expect(field().controller!.text, 'test-password');
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  test('order status colors are distinct and labels are retained', () {
    const statuses=['NEW','CONFIRMED','DELIVERING','COMPLETED','CANCELLED'];
    expect(statuses.map(orderStatusPalette).toSet().length,5);
    expect(statuses.map(orderStatus).toList(),['Chờ xác nhận','Đã xác nhận','Đang giao','Hoàn thành','Đã hủy']);
    for(final status in statuses){
      final (bg,fg)=orderStatusPalette(status);
      expect((bg.computeLuminance()+.05)/(fg.computeLuminance()+.05),greaterThanOrEqualTo(4.5));
    }
  });

  testWidgets('customer artwork is absent outside the login screen', (tester) async {
    await open(tester, AppChannel.customer, FakeApi('CUSTOMER'), FakeStore());
    expect(find.byType(LoginBackdrop), findsOneWidget);
    await tap(tester, find.text('Tạo tài khoản'));
    expect(find.byType(LoginBackdrop), findsNothing);
    await tap(tester, find.text('Về đăng nhập'));
    expect(find.byType(LoginBackdrop), findsOneWidget);
    await tap(tester, find.text('Quên mật khẩu?'));
    expect(find.byType(LoginBackdrop), findsNothing);
  });

  testWidgets('customer never invokes the APK updater or disrupts account layout', (tester) async {
    const channel=MethodChannel('vn.tando/app_update');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls=<String>[];
    messenger.setMockMethodCallHandler(channel,(call) async {
      calls.add(call.method);
      return {'status':'none'};
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    await tester.binding.setSurfaceSize(const Size(390,720));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(TandoApp(channel:AppChannel.customer,
      authApi:FakeApi('CUSTOMER'),sessionStore:FakeStore('test.signed'),updatesEnabled:true));
    await tester.pumpAndSettle();
    await tap(tester,find.text('Tài khoản'));
    final account=find.byType(AccountPanel);
    final update=find.descendant(of:account,matching:find.widgetWithText(ListTile,'Kiểm tra cập nhật'));
    await tester.ensureVisible(update);
    await tester.pumpAndSettle();
    final before=tester.getRect(account);
    final navBefore=tester.getRect(find.byType(NavigationBar));
    expect(tester.widget<ListTile>(update).enabled,isFalse);
    await tester.tap(update);
    await tester.pumpAndSettle();
    expect(calls,isEmpty);
    expect(find.text('Có bản cập nhật mới'),findsNothing);
    expect(tester.getRect(account),before);
    expect(tester.getRect(find.byType(NavigationBar)),navBefore);
    expect(tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex,4);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test('production origin requires HTTPS and no extra URL components', () {
    for (final value in ['', 'http://api.example.invalid', 'https://api.example.invalid/path',
      'https://user@api.example.invalid', 'https://api.example.invalid?token=x',
      'https://127.0.0.1', 'https://192.0.2.1', 'https://[::1]', 'https://2130706433',
      'https://0x7f.0.0.0x1', 'https://a.-bad.example', 'https://a.bad-.example',
      'https://localhost', 'https://a..example.invalid']) {
      expect(TandoAuthApi.parseOrigin(value), isNull);
    }
    expect(TandoAuthApi.parseOrigin('https://api.example.invalid/')?.origin, 'https://api.example.invalid');
    expect(TandoAuthApi.parseOrigin('https://ik5uf7pptx22qo81b0vzfr2e.sin.prisma.build'), isNull);
    expect(TandoAuthApi.parseOrigin('https://tando.example.com'), isNull);
  });

  testWidgets('customer login unlocks only customer navigation and profile', (tester) async {
    final api = FakeApi('CUSTOMER');
    final store = FakeStore();
    await open(tester, AppChannel.customer, api, store);
    expect(find.byType(NavigationBar), findsNothing);
    await login(tester);
    expect(store.token, 'test.signed');
    expect(find.text('Đặt nhanh'), findsOneWidget);
    expect(find.text('Khách hàng'), findsNothing);
    expect(find.byTooltip('Thông báo'), findsOneWidget);
    expect(find.byTooltip('Giỏ hàng'), findsOneWidget);
    await tap(tester, find.text('Sản phẩm'));
    expect(tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex, 1);
    expect(api.calls, contains('POST /api/v1/catalog/products/search'));
    await tap(tester, find.text('Tài khoản'));
    expect(find.text('Hồ sơ khách hàng'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    await tap(tester, find.byTooltip('Sửa Hồ sơ khách hàng'));
    expect(find.byType(TextField), findsNWidgets(4));
    await tap(tester, find.text('Hủy'));
    expect(find.byType(TextField), findsNothing);
    expect(api.calls, contains('GET /api/v1/me/addresses'));
    expect(api.calls, contains('GET /api/v1/me/invoice'));
    expect(api.calls, contains('GET /api/v1/me/address-locations'));
    expect(find.byTooltip('Đăng xuất'), findsNothing);
  });

  testWidgets('cart badge shows stored quantity and confirmed add, edit and remove', (tester) async {
    final api=BadgeCartApi();
    await open(tester,AppChannel.customer,api,FakeStore('test.signed'));
    final badge=find.byKey(const ValueKey('cart-count-badge'));
    int count()=>tester.widget<RedCountBadge>(badge).count;
    expect(count(),2);
    expect(api.cartReads,1);
    await tap(tester,find.text('Đặt nhanh'));
    expect(api.cartReads,1);
    await tap(tester,find.byTooltip('Thêm nhanh'));
    expect(count(),3);
    expect(api.cartReads,1);
    await tap(tester,find.byTooltip('Giỏ hàng'));
    await tap(tester,find.byTooltip('Tăng số lượng'));
    expect(count(),4);
    await tap(tester,find.byTooltip('Giảm số lượng'));
    expect(count(),3);
    await tap(tester,find.byTooltip('Xóa khỏi giỏ'));
    expect(count(),0);
    final widget=tester.widget<Badge>(find.descendant(of:badge,matching:find.byType(Badge)));
    expect(widget.isLabelVisible,isFalse);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('cart number can be selected and replaced in one validated write', (tester) async {
    final api=BadgeCartApi();
    await open(tester,AppChannel.customer,api,FakeStore('test.signed'));
    await tap(tester,find.byTooltip('Giỏ hàng'));
    await tap(tester,find.byTooltip('Nhập số lượng'));
    final input=find.byKey(const ValueKey('cart-quantity-input'));
    final controller=tester.widget<TextField>(input).controller!;
    expect(controller.text,'2');
    expect(controller.selection.start,0);
    expect(controller.selection.end,1);
    for(final invalid in ['0','1000','-5','1.5','']){
      await tester.enterText(input,invalid);
      await tester.pump();
      expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton,'Lưu')).onPressed,isNull);
    }
    expect(api.cartWrites,0);
    await tester.enterText(input,'100');
    await tester.pump();
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton,'Lưu')).onPressed,isNotNull);
    await tap(tester,find.widgetWithText(FilledButton,'Lưu'));
    expect(api.quantity,100);
    expect(api.cartWrites,1);
    expect(tester.widget<RedCountBadge>(find.byKey(const ValueKey('cart-count-badge'))).count,100);
    await tap(tester,find.byTooltip('Nhập số lượng'));
    expect(tester.widget<TextField>(input).controller!.selection, const TextSelection(baseOffset:0,extentOffset:3));
    await tap(tester,find.widgetWithText(FilledButton,'Lưu'));
    expect(api.cartWrites,1);
    await tap(tester,find.byTooltip('Nhập số lượng'));
    await tester.enterText(input,'23');
    await tap(tester,find.text('Hủy'));
    expect(api.cartWrites,1);
    expect(api.quantity,100);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('admin requires server admin role, restores valid session', (tester) async {
    final api = FakeApi('ADMIN');
    await open(tester, AppChannel.admin, api, FakeStore('test.signed'));
    expect(api.calls, contains('GET /api/v1/admin/session'));
    expect(find.text('Khách hàng'), findsOneWidget);
    expect(find.text('Đặt nhanh'), findsNothing);
    await tap(tester, find.text('Khách hàng'));
    expect(tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex, 2);
  });

  testWidgets('wrong role never stored or granted access', (tester) async {
    final api = FakeApi('CUSTOMER');
    final store = FakeStore();
    await open(tester, AppChannel.admin, api, store);
    expect(find.text('Tạo tài khoản'), findsNothing);
    await login(tester);
    expect(find.byType(NavigationBar), findsNothing);
    expect(find.textContaining('không có quyền'), findsOneWidget);
    expect(store.token, isNull);
    expect(api.calls, contains('POST /api/v1/auth/logout'));
  });

  testWidgets('expired sessions wiped, network outage blocks stored sessions', (tester) async {
    final api = FakeApi('CUSTOMER')..offline = true;
    final store = FakeStore('test.signed');
    await open(tester, AppChannel.customer, api, store);
    expect(find.byType(NavigationBar), findsNothing);
    expect(store.token, 'test.signed');
    api.offline = false;
    api.expired = true;
    await tap(tester, find.widgetWithText(FilledButton, 'Thử lại'));
    expect(store.token, isNull);
    expect(find.widgetWithText(FilledButton, 'Đăng nhập'), findsOneWidget);
  });

  testWidgets('customer signup, resend, OTP and password reset', (tester) async {
    final api = FakeApi('CUSTOMER');
    await open(tester, AppChannel.customer, api, FakeStore());
    await tap(tester, find.text('Tạo tài khoản'));
    await tester.enterText(find.byType(TextFormField).at(0), 'Khách thử');
    await tester.enterText(find.byType(TextFormField).at(1), 'test@example.invalid');
    await tester.enterText(find.byType(TextFormField).at(2), 'test-password');
    await tap(tester, find.widgetWithText(FilledButton, 'Đăng ký'));
    await tap(tester, find.text('Gửi lại mã OTP'));
    await tester.enterText(find.byType(TextFormField).at(1), '123456');
    await tap(tester, find.widgetWithText(FilledButton, 'Xác thực email'));
    await tap(tester, find.text('Quên mật khẩu?'));
    await tap(tester, find.widgetWithText(FilledButton, 'Quên mật khẩu'));
    await tester.enterText(find.byType(TextFormField).at(1), '123456');
    await tester.enterText(find.byType(TextFormField).at(2), 'new-password');
    await tap(tester, find.widgetWithText(FilledButton, 'Đặt lại mật khẩu'));
    expect(api.calls, containsAllInOrder([
      'POST /api/v1/auth/signup', 'POST /api/v1/auth/resend-verification',
      'POST /api/v1/auth/verify-email', 'POST /api/v1/auth/forgot-password',
      'POST /api/v1/auth/reset-password',
    ]));
    expect(find.widgetWithText(FilledButton, 'Đăng nhập'), findsOneWidget);
  });

  testWidgets('logout wipes device credential despite upstream failure', (tester) async {
    final api = FakeApi('CUSTOMER')..logoutFails = true;
    final store = FakeStore('test.signed');
    await open(tester, AppChannel.customer, api, store);
    await logoutCustomer(tester);
    expect(api.calls, contains('POST /api/v1/auth/logout'));
    expect(store.token, isNull);
    expect(find.byType(NavigationBar), findsNothing);
    expect(find.widgetWithText(FilledButton, 'Đăng nhập'), findsOneWidget);
  });

  testWidgets('failed local wipe locks app until secure storage clears', (tester) async {
    final api = FakeApi('CUSTOMER');
    final store = FakeStore('test.signed')..clearFails = true;
    await open(tester, AppChannel.customer, api, store);
    await logoutCustomer(tester);
    expect(api.calls, contains('POST /api/v1/auth/logout'));
    expect(find.byType(NavigationBar), findsNothing);
    expect(find.text('Kiểm tra phiên đăng nhập'), findsOneWidget);
    store.clearFails = false;
    await tap(tester, find.widgetWithText(FilledButton, 'Thử lại'));
    expect(store.token, isNull);
    expect(find.widgetWithText(FilledButton, 'Đăng nhập'), findsOneWidget);
  });
  testWidgets('background outage retains token and the selected tab draft, then retries', (tester) async {
    final api = FakeApi('CUSTOMER');
    final store = FakeStore('test.signed');
    await open(tester, AppChannel.customer, api, store);
    await tap(tester, find.text('Sản phẩm'));
    await tester.enterText(find.byType(TextField).first, 'draft SKU');
    tester.testTextInput.hide();
    await tester.pumpAndSettle();
    api.offline = true;
    backgroundAndResume(tester);
    await tester.pumpAndSettle();
    expect(store.token, 'test.signed');
    expect(store.clears, 0);
    expect(find.text('Chưa xác nhận được phiên').hitTestable(), findsOneWidget);
    expect(find.byType(NavigationBar).hitTestable(), findsNothing);
    api.offline = false;
    await tap(tester, find.widgetWithText(FilledButton, 'Thử lại').hitTestable());
    expect(tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex, 1);
    expect(tester.widget<TextField>(find.byType(TextField).first).controller?.text, 'draft SKU');
    expect(store.clears, 0);
  });

  testWidgets('inactive-only focus change does not revalidate; real resume detects revocation', (tester) async {
    final api = FakeApi('ADMIN');
    final store = FakeStore('test.signed');
    await open(tester, AppChannel.admin, api, store);
    int checks() => api.calls.where((c) => c == 'GET /api/v1/admin/session').length;
    final before = checks();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(checks(), before);
    api.expired = true;
    backgroundAndResume(tester);
    // A settled frame is not proof that the asynchronous secure-store clear
    // has completed. Drive the full validation/clear path with a bounded wait.
    await tester.pump();
    for (var i = 0; i < 20 && store.token != null; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await tester.pumpAndSettle();
    expect(checks(), before + 1);
    expect(api.sessionTokens, ['test.signed', 'test.signed'],
      reason: 'Both session checks must use the saved credential.');
    expect(api.expiredRejections, 1, reason: 'The fake provider must actually reject the resumed session.');
    expect(store.clears, 1, reason: 'Visible gate messages: ${tester.widgetList<Text>(find.byType(Text)).map((w) => w.data).whereType<String>().join(" | ")}');
    expect(store.token, isNull);
    expect(find.byType(NavigationBar), findsNothing);
    expect(find.widgetWithText(FilledButton, 'Đăng nhập'), findsOneWidget);
  });

  for (final revokeFails in [false, true]) {
    testWidgets('logout signs out the renewed token without restoring local storage: revokeFails=$revokeFails', (tester) async {
      const push = MethodChannel('vn.tando/push');
      final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(push, (call) async =>
        call.method == 'installationId' ? 'fixture-installation' : null);
      addTearDown(() => messenger.setMockMethodCallHandler(push, null));
      final store = FakeStore('test.signed');
      final api = NativeLogoutApi(store, revokeFails: revokeFails);
      await open(tester, AppChannel.customer, api, store);
      await logoutCustomer(tester);
      expect(api.deviceTokens, ['test.signed']);
      expect(api.clearedAtRevoke, [true]);
      expect(api.logoutTokens, ['rotated.signed']);
      expect(store.token, isNull);
      expect(store.clears, 1);
      expect(find.byType(NavigationBar), findsNothing);
      expect(find.widgetWithText(FilledButton, 'Đăng nhập'), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
    });
  }

  testWidgets('logout clears local credential before draining late provider renewal', (tester) async {
    final api = LateLogoutApi();
    final store = FakeStore('test.signed');
    late AuthApi scopedApi;
    late String handle;
    await tester.pumpWidget(MaterialApp(home: AuthGate(
      admin:false,api:api,store:store,
      builder: (account, token, scoped, logout, error) {
        scopedApi = scoped;
        handle = token;
        return Scaffold(body: FilledButton(onPressed:logout,child:const Text('Fixture logout')));
      },
    )));
    await tester.pumpAndSettle();
    final pending = scopedApi.call('/api/v1/me/notifications',token:handle);
    final checked = expectLater(pending,throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_changed')));
    await tester.pump();
    await tester.tap(find.text('Fixture logout'));
    await tester.pump();
    expect(store.token,isNull);
    expect(store.clears,1);
    expect(api.logoutTokens,isEmpty);
    api.lateReply.complete(const AuthReply({'ok':true},token:'late.signed'));
    await tester.pumpAndSettle();
    await checked;
    expect(api.logoutTokens,unorderedEquals(['test.signed','late.signed']));
    expect(store.token,isNull);
    expect(find.widgetWithText(FilledButton,'Đăng nhập'),findsOneWidget);
  });

}
