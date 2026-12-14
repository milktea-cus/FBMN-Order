import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/customer_home_panel.dart';
import 'package:tando/core/home_content.dart';
import 'package:tando/core/catalog_panel.dart';
import 'package:tando/core/featured_category_grid.dart';
import 'package:tando/core/catalog_images.dart';

const image = '12345678-1234-4123-8123-123456789abc.jpg';
final epoch = DateTime.utc(2026, 12, 2, 10);
String instant(DateTime t) => DateTime.fromMillisecondsSinceEpoch(t.millisecondsSinceEpoch, isUtc: true).toIso8601String();
HomeMap banner(String id, String title) => {'id': id, 'title': title, 'enabled': true,
  'startAt': null, 'endAt': null, 'imageKey': image, 'action': {'type': 'none'}};
HomeMap popup({bool cta = false}) => {'id': 'campaign', 'title': 'Ưu đãi thử',
  'enabled': true, 'startAt': null, 'endAt': null, 'imageKey': null, 'description': 'Nội dung thử',
  'buttonLabel': cta ? 'Xem mặt hàng' : '', 'cooldownSeconds': 60,
  'action': cta ? {'type': 'product', 'targetId': 'p1'} : {'type': 'none'}};
HomeMap promotion() => {'id': 'promo', 'title': 'Sự kiện thử', 'enabled': true,
  'startAt': null, 'endAt': instant(epoch.add(const Duration(seconds: 5))), 'imageKey': image,
  'album': [image], 'description': 'Thông tin sự kiện thử'};
HomeMap product() => {'id': 'p1', 'name': 'Mặt hàng thử', 'active': true, 'sku': 'SKU1',
  'unit': 'Chai', 'priceVnd': 12000, 'minPriceVnd': 12000, 'maxPriceVnd': 12000,
  'imageKey': null, 'hasVariants': false, 'variants': [], 'description': ''};

class HomeFixture implements AuthApi {
  HomeFixture(this.elapsed, {this.campaign = true, this.cta = false, this.promo = false, this.personal = false, this.multi = false, this.categories = false, this.featured = false, this.featuredItems});
  final Duration Function() elapsed;
  final bool campaign, cta, promo, personal, multi, categories, featured;
  final List<HomeMap>? featuredItems;
  static const categoryFixtures = [
    {'id': 'g2', 'name': 'Tập Luxury', 'active': true,'line':'NOTEBOOK',
      'iconKey':'12345678-1234-4123-8123-123456789abc.png'},
    {'id': 'g1', 'name': 'Bút', 'active': true,'line':'STATIONERY'},
    {'id': 'g3', 'name': 'Tập học sinh', 'active': true},
    {'id': 'g4', 'name': 'Giấy', 'active': true},
    {'id': 'g5', 'name': 'Thước', 'active': true},
  ];
  String? searchedGroup;
  bool failDismiss = false;
  Duration firstHomeLatency = Duration.zero;
  Duration refreshLatency = Duration.zero;
  Duration? dismissedUntil;
  int homeReads = 0, dismissAttempts = 0, orderReads = 0;
  final dismissedIds = <String>[];
  List<Map<String, dynamic>> cartItems = [];
  final paths = <String>[];

  HomeMap payload() {
    final now = epoch.add(elapsed());
    final show = campaign && (dismissedUntil == null || elapsed() >= dismissedUntil!);
    final showPromo = promo && now.isBefore(epoch.add(const Duration(seconds: 5)));
    return {'revision': 1, 'serverTime': instant(now), 'refreshAfterSeconds': 15,
      'nextChangeAt': showPromo ? instant(epoch.add(const Duration(seconds: 5))) :
        dismissedUntil != null && elapsed() < dismissedUntil! ? instant(epoch.add(dismissedUntil!)) : null,
      'blocks': [if (showPromo) 'promotions', if (featured) 'featuredProducts',
        if (categories) 'featuredCategories', if (show) 'popup'],
      'heroSlideSeconds': 2, 'banners': [], 'promotions': [if (showPromo) promotion()],
      'featuredProducts': featured ? (featuredItems ?? [product()]) : [], 'featuredCategories': categories ? categoryFixtures : [],
      'popup': show ? popup(cta: cta) : null,
      if (multi) 'popupSlideSeconds': 2,
      if (multi) 'popups': [if (show) popup(cta: cta), if (show) {...popup(), 'id': 'second', 'title': 'Ưu đãi thứ hai'}]};
  }

  @override
  Future<AuthReply> call(String path, {String method = 'GET', Map<String, Object?>? body, String? token}) async {
    expect(token, 'fixture.signed');
    paths.add('$method $path');
    if (path == '/api/v1/me/home' && method == 'GET') {
      homeReads++;
      final delay = homeReads == 1 ? firstHomeLatency : refreshLatency;
      if (delay > Duration.zero) {
        await Future<void>.delayed(delay);
      }
      return AuthReply(payload());
    }
    if (path == '/api/v1/me/home/popup/dismiss') {
      expect(method, 'POST');
      final id = body?['campaignId'];
      expect(multi ? ['campaign', 'second'] : ['campaign'], contains(id));
      dismissedIds.add(id as String);
      dismissAttempts++;
      if (failDismiss) throw const AuthFailure('unavailable', 503);
      dismissedUntil ??= elapsed() + const Duration(seconds: 60);
      return const AuthReply({'ok': true});
    }
    if (path == '/api/v1/me/orders/search') {
      expect(body, {'offset': 0, 'status': 'DELIVERING'});
      orderReads++;
      return AuthReply({'orders': [if (personal) {'id': 'o1', 'code': 'TD-TEST', 'status': 'DELIVERING',
        'totalVnd': 12000, 'createdAt': instant(epoch)}], 'nextOffset': null});
    }
    if (path == '/api/v1/me/orders/purchased-products') {
      return AuthReply({'products': [if (personal) {'productId': 'p1', 'variantId': 'v1',
        'name': 'Mua lại thử', 'variantName': 'Loại thử', 'unit': 'Chai', 'priceVnd': 12000,
        'available': true}], 'nextOffset': null});
    }
    if (path == '/api/v1/catalog/groups') return const AuthReply({'groups': categoryFixtures});
    if (path == '/api/v1/catalog/products/search') {
      searchedGroup = body?['groupId'] as String?;
      return const AuthReply({'products': [], 'nextOffset': null});
    }
    if (path == '/api/v1/catalog/products/p1') return AuthReply({'product': product()});
    if (path == '/api/v1/me/cart' && method == 'GET') return AuthReply({'cart': {'version': null, 'lines': cartItems}});
    if (path == '/api/v1/me/cart' && method == 'PUT') {
      cartItems = (body!['items'] as List).map((v) => Map<String, dynamic>.from(v as Map)).toList();
      return AuthReply({'cart': {'version': 'v', 'lines': cartItems}});
    }
    throw const AuthFailure('not_found', 404);
  }
}

Future<void> mount(WidgetTester tester, HomeFixture api, {ValueNotifier<bool>? visible,
    ValueChanged<String>? openOrder, bool narrow = false, bool bold = false}) async {
  final panel = CustomerHomePanel(api: api, token: 'fixture.signed',
    monotonicNow: api.elapsed, sessionError: (_) => fail('session'),
    openOrders: () {},
    openOrder: openOrder ?? (_) {});
  await tester.pumpWidget(MaterialApp(
    builder: narrow || bold ? (context, child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(
        textScaler: TextScaler.linear(narrow ? 1.8 : 1.0), boldText: bold), child: child!) : null,
    home: Scaffold(body: visible == null ? panel : ValueListenableBuilder<bool>(
      valueListenable: visible, child: panel,
      builder: (_, value, child) => Offstage(offstage: !value, child: TickerMode(enabled: value, child: child!)),
    ))));
  await tester.pumpAndSettle();
}

Duration Function() clock(WidgetTester tester) {
  final start = tester.binding.clock.now();
  return () => tester.binding.clock.now().difference(start);
}

Future<void> tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  expect(finder.hitTestable(), findsOneWidget);
  await tester.tap(finder.hitTestable());
  await tester.pumpAndSettle();
}

void main() {
  test('transparent popup projection resolves PNG while retaining old JPG support', () {
    final fixture = HomeFixture(() => Duration.zero, multi: true);
    final payload = fixture.payload();
    final png = image.replaceFirst('.jpg', '.png');
    final alpha = {...popup(), 'transparentImageKey': png};
    final legacy = {...popup(), 'id': 'second', 'imageKey': image};
    payload['popup'] = alpha;
    payload['popups'] = [alpha, legacy];
    final snapshot = CustomerHomeSnapshot.fromJson(payload);
    expect(snapshot.popups.map((item) => item['imageKey']), [png, image]);
    final invalid = {...alpha, 'transparentImageKey': image};
    payload['popup'] = invalid;
    payload['popups'] = [invalid, legacy];
    expect(() => CustomerHomeSnapshot.fromJson(payload), throwsFormatException);
  });
  test('featured stationery box ranges parse and render without inventing retail prices',(){
    final item={...product(),'productLine':'STATIONERY','unit':'Cái','retailOrderable':false,
      'minPriceVnd':54000,'maxPriceVnd':54000,'packPrices':{'Hộp':{'min':54000,'max':54000}}};
    final fixture=HomeFixture(()=>Duration.zero,featured:true,featuredItems:[item]);
    final parsed=CustomerHomeSnapshot.fromJson(fixture.payload());
    expect(parsed.products.single['packPrices'],item['packPrices']);
    expect(catalogDisplayPrices(parsed.products.single),'Hộp: 54.000đ');
    expect(()=>CustomerHomeSnapshot.fromJson({...fixture.payload(),
      'featuredProducts':[{...item,'productLine':'NOTEBOOK'}]}),throwsFormatException);
  });
  test('rejects inconsistent active blocks and expired campaigns', () {
    final api = HomeFixture(() => Duration.zero);
    final raw = api.payload();
    final parsed = CustomerHomeSnapshot.fromJson(raw);
    expect(parsed.popup!['id'], 'campaign');
    expect(() => CustomerHomeSnapshot.fromJson({...raw, 'blocks': []}), throwsFormatException);
    expect(() => CustomerHomeSnapshot.fromJson({...raw, 'popup': {...popup(), 'endAt': instant(epoch)}}),
      throwsFormatException);
    expect(() => CustomerHomeSnapshot.fromJson({...raw, 'nextChangeAt': instant(epoch)}), throwsFormatException);
  });

  testWidgets('popup closes immediately offline, retries on home reentry, no hidden polling', (tester) async {
    final api = HomeFixture(clock(tester))..failDismiss = true;
    final visible = ValueNotifier(true);
    addTearDown(visible.dispose);
    await mount(tester, api, visible: visible);
    expect(find.byTooltip('Đóng popup'), findsOneWidget);
    await tap(tester, find.byTooltip('Đóng popup'));
    expect(find.byTooltip('Đóng popup'), findsNothing);
    expect(api.dismissAttempts, 1);
    final reads = api.homeReads;
    visible.value = false;
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 20));
    expect(api.homeReads, reads);
    api.failDismiss = false;
    visible.value = true;
    await tester.pumpAndSettle();
    expect(api.dismissAttempts, 2);
    expect(api.homeReads, greaterThan(reads));
    expect(find.byTooltip('Đóng popup'), findsNothing);
    await tester.pump(const Duration(seconds: 61));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Đóng popup'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('CTA opens existing product dialog; no homepage polling behind dialog or checkout', (tester) async {
    final api = HomeFixture(clock(tester), cta: true);
    await mount(tester, api);
    await tap(tester, find.text('Xem mặt hàng'));
    expect(find.byType(ProductCartDialog), findsOneWidget);
    expect(api.dismissAttempts, 1);
    final reads = api.homeReads;
    await tester.pump(const Duration(seconds: 20));
    await tester.pumpAndSettle();
    expect(api.homeReads, reads);
    await tap(tester, find.byTooltip('Tăng số lượng'));
    await tap(tester, find.text('Thêm vào giỏ'));
    expect(api.cartItems, [{'productId': 'p1', 'variantId': null, 'quantity': 1}]);
    expect(find.byTooltip('Đóng popup'), findsNothing);
    expect(api.paths.any((path) => path.contains('checkout')), isFalse);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('multiple popups advance inside one overlay and close together', (tester) async {
    final api = HomeFixture(clock(tester), multi: true);
    await mount(tester, api);
    expect(find.text('Ưu đãi thử'), findsOneWidget);
    expect(find.byTooltip('Đóng popup'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
    expect(find.text('Ưu đãi thứ hai'), findsOneWidget);
    expect(api.dismissAttempts, 0);
    await tap(tester, find.byTooltip('Đóng popup'));
    expect(api.dismissedIds, ['campaign', 'second']);
    expect(find.byTooltip('Đóng popup'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('home does not duplicate the bottom catalog and quick navigation', (tester) async {
    final api = HomeFixture(clock(tester), campaign: false);
    await mount(tester, api);
    expect(find.text('Xem sản phẩm'), findsNothing);
    expect(find.text('Mua nhanh'), findsNothing);
    expect(find.text('Liên hệ hỗ trợ'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('featured products fit actual text without an oversized bottom gap', (tester) async {
    await tester.binding.setSurfaceSize(const Size(390,720));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    for(final (narrow,bold) in [(false,false),(true,false),(true,true)]){
      await mount(tester,HomeFixture(clock(tester),campaign:false,featured:true),narrow:narrow,bold:bold);
      final strip=find.byKey(const ValueKey('featured-product-strip'));
      final unit=find.descendant(of:strip,matching:find.text('12.000đ / Chai'));
      expect(unit,findsOneWidget);
      final bottom=tester.getBottomLeft(strip).dy-tester.getBottomLeft(unit).dy;
      expect(bottom,greaterThanOrEqualTo(0));
      expect(bottom,lessThan(20));
      expect(tester.takeException(),isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    }
  });

  testWidgets('featured cards align titles and price lines across mixed products', (tester) async {
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final products = [
      product(),
      {...product(), 'id': 'p2', 'name': 'Sản phẩm tên dài cần hiển thị nhiều dòng',
        'minPriceVnd': 18000, 'maxPriceVnd': 25000, 'unit': 'Hộp'},
      {...product(), 'id': 'p3', 'name': 'Mặt hàng thứ ba', 'unit': 'Gói'},
    ];
    for (final width in [320.0, 390.0]) {
      await tester.binding.setSurfaceSize(Size(width, 720));
      for (final large in [false, true]) {
        await mount(tester, HomeFixture(clock(tester), campaign: false, featured: true,
          featuredItems: products), narrow: large, bold: large);
        final strip = find.byKey(const ValueKey('featured-product-strip'));
        final first = find.byKey(const ValueKey('featured-product-p1'));
        final second = find.byKey(const ValueKey('featured-product-p2'));
        Finder label(Finder card, String text) => find.descendant(of: card, matching: find.text(text));
        final firstPrice = label(first, '12.000đ / Chai');
        final secondPrice = label(second, '18.000đ – 25.000đ / Hộp');
        expect(tester.getSize(first), tester.getSize(second));
        expect(tester.getTopLeft(first).dy, tester.getTopLeft(second).dy);
        expect(tester.getTopLeft(firstPrice).dy, tester.getTopLeft(secondPrice).dy);
        expect(tester.widget<Text>(firstPrice).style?.fontWeight, FontWeight.w700);
        expect(tester.getBottomLeft(strip).dy - tester.getBottomLeft(secondPrice).dy, inInclusiveRange(0, 12));
        expect(find.ancestor(of: strip, matching: find.byType(Card)), findsNothing);
        expect(tester.getTopRight(second).dx, lessThanOrEqualTo(tester.getTopRight(strip).dx + 1));
        expect(tester.takeException(), isNull);
        await tester.drag(strip, const Offset(-240, 0));
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('featured-product-p3')).hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
      }
    }
  });

  testWidgets('featured notebook shows one reference price and one carton price', (tester) async {
    final book = {...product(), 'unit':'Quyển', 'productLine':'NOTEBOOK',
      'retailEnabled':false, 'retailOrderable':false, 'showUnitPrice':true,
      'minPriceVnd':980000, 'maxPriceVnd':980000,
      'minUnitPriceVnd':9800, 'maxUnitPriceVnd':9800,
      'packPrices':{'Thùng':{'min':980000,'max':980000}}};
    await mount(tester, HomeFixture(clock(tester), campaign:false, featured:true,
      featuredItems:[book]));
    final card=find.byKey(const ValueKey('featured-product-p1'));
    expect(find.descendant(of:card,matching:find.text('Tham khảo: 9.800đ / Quyển\nThùng: 980.000đ')),findsOneWidget);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
    await mount(tester,HomeFixture(clock(tester),campaign:false,featured:true,featuredItems:[
      {...book,'showUnitPrice':false,'minUnitPriceVnd':null,'maxUnitPriceVnd':null}
    ]));
    expect(find.descendant(of:card,matching:find.text('Thùng: 980.000đ')),findsOneWidget);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('featured categories keep configured order and open the exact category', (tester) async {
    await tester.binding.setSurfaceSize(const Size(390, 720));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final api = HomeFixture(clock(tester), campaign: false, categories: true);
    await mount(tester, api);
    final tiles = [for (final id in ['g2','g1','g3','g4','g5'])
      find.byKey(ValueKey('featured-category-$id'))];
    expect(find.byType(FeaturedCategoryGrid), findsOneWidget);
    final first = tester.getTopLeft(tiles.first);
    for (var i = 1; i < 4; i++) {
      expect(tester.getTopLeft(tiles[i]).dy, first.dy);
      expect(tester.getTopLeft(tiles[i]).dx, greaterThan(tester.getTopLeft(tiles[i-1]).dx));
      expect(tester.getSize(tiles[i]), tester.getSize(tiles.first));
    }
    expect(tester.getTopLeft(tiles.last).dy, greaterThan(first.dy));
    final custom=find.descendant(of:tiles.first,matching:find.byType(CategoryIcon));
    expect(tester.widget<CategoryIcon>(custom).iconKey,'12345678-1234-4123-8123-123456789abc.png');
    expect(find.descendant(of:tiles[1],matching:find.byIcon(Icons.edit_outlined)),findsOneWidget);
    expect(find.ancestor(of:find.byType(FeaturedCategoryGrid),matching:find.byType(Card)),findsNothing);
    expect(tester.widget<Material>(tiles.first).color,Colors.transparent);
    await tap(tester, tiles.first);
    expect(find.byType(CatalogPanel), findsOneWidget);
    expect(api.searchedGroup, 'g2');
    final dropdown = tester.widget<DropdownButtonFormField<String>>(
      find.byType(DropdownButtonFormField<String>));
    expect(dropdown.initialValue, 'g2');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('featured category grid adapts for narrow phones and unknown names', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 720));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final api = HomeFixture(clock(tester), campaign: false, categories: true);
    await mount(tester, api, narrow: true);
    final first = find.byKey(const ValueKey('featured-category-g2'));
    final second = find.byKey(const ValueKey('featured-category-g1'));
    final third = find.byKey(const ValueKey('featured-category-g3'));
    expect(tester.getTopLeft(second).dy, tester.getTopLeft(first).dy);
    expect(tester.getTopLeft(third).dy, greaterThan(tester.getTopLeft(first).dy));
    expect(CategoryIcon.iconFor(null), Icons.category_outlined);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('hero automatically advances and stops when hidden', (tester) async {
    final running = ValueNotifier(true);
    addTearDown(running.dispose);
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ValueListenableBuilder<bool>(
      valueListenable: running, builder: (_, value, _) => CustomerHeroCarousel(
        banners: [banner('b1', 'Banner một'), banner('b2', 'Banner hai')],
        seconds: 2, running: value, onAction: (_) {})))));
    await tester.pumpAndSettle();
    expect(find.text('Banner một'), findsOneWidget);
    final title = tester.widget<Text>(find.text('Banner một'));
    expect(title.style?.fontWeight, FontWeight.w800);
    expect(title.style?.fontFamily, 'serif');
    expect(title.style?.color, Theme.of(tester.element(find.text('Banner một'))).colorScheme.primary);
    expect(find.text('1/2'), findsNothing);
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
    expect(find.text('Banner hai'), findsOneWidget);
    expect(find.text('2/2'), findsNothing);
    running.value = false;
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 5));
    expect(find.text('Banner hai'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('slow initial response does not age freshly received server time', (tester) async {
    final api = HomeFixture(clock(tester), campaign: false, promo: true)
      ..firstHomeLatency = const Duration(seconds: 3);
    await mount(tester, api);
    expect(api.homeReads, 1);
    expect(find.text('Sự kiện thử'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(find.text('Sự kiện thử'), findsNothing);
    expect(api.homeReads, greaterThan(1));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('promotion opens detail and disappears at server end boundary', (tester) async {
    final api = HomeFixture(clock(tester), campaign: false, promo: true);
    await mount(tester, api);
    await tap(tester, find.text('Sự kiện thử'));
    expect(find.byType(SelectableText), findsOneWidget);
    await tap(tester, find.text('Đóng'));
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(find.text('Sự kiện thử'), findsNothing);
    expect(find.text('Khuyến mãi'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('home shows delivering order only and never loads purchased products', (tester) async {
    final api = HomeFixture(clock(tester), campaign: false, personal: true);
    String? selected;
    await mount(tester, api, openOrder: (id) => selected = id);
    await tap(tester, find.text('TD-TEST'));
    expect(selected, 'o1');
    expect(find.text('Mua lại'), findsNothing);
    expect(find.text('Mua lại thử'), findsNothing);
    expect(find.byTooltip('Mua lại — thêm 1 vào giỏ'), findsNothing);
    expect(api.paths.where((path) => path.contains('purchased-products')), isEmpty);
    expect(api.cartItems, isEmpty);
    expect(api.orderReads, 1);
    await tester.widget<RefreshIndicator>(find.byType(RefreshIndicator)).onRefresh();
    await tester.pumpAndSettle();
    expect(api.orderReads, 2);
    expect(api.paths.where((path) => path.contains('purchased-products')), isEmpty);
    expect(find.text('TD-TEST'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('popup fits 320px with large accessibility text', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final api = HomeFixture(clock(tester));
    await mount(tester, api, narrow: true);
    expect(find.byTooltip('Đóng popup').hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
