import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/home_content.dart';
import 'package:tando/core/home_admin_panel.dart';
import 'package:tando/core/featured_category_grid.dart';

const fixtureImage = '12345678-1234-4123-8123-123456789abc.jpg';

class HomeFixture implements AuthApi {
  int revision = 0;
  int? publishedRevision;
  HomeDraft draft = HomeDraft.empty();
  HomeDraft? published;
  bool conflict = false;
  final methods = <String>[];

  @override
  Future<AuthReply> call(String path, {String method = 'GET', Map<String, Object?>? body, String? token}) async {
    expect(token, 'fixture.signed');
    methods.add('$method $path');
    const root = HomeAdminClient.path;
    if (path == root && method == 'GET') {
      return AuthReply({'revision': revision, 'draft': draft.copy().toJson(),
        'publishedRevision': publishedRevision, 'published': published?.copy().toJson()});
    }
    if (path == root && method == 'PUT') {
      if (conflict || body?['revision'] != revision) throw const AuthFailure('home_revision_conflict', 409);
      draft = HomeDraft.fromJson(body!['content']);
      revision++;
      return AuthReply({'revision': revision, 'draft': draft.copy().toJson()});
    }
    if ((path == '$root/publish' || path == '$root/unpublish') && method == 'POST') {
      if (body?['revision'] != revision) throw const AuthFailure('home_revision_conflict', 409);
      revision++;
      final clear = path.endsWith('/unpublish');
      publishedRevision = clear ? null : revision;
      published = clear ? null : draft.copy();
      return AuthReply({'revision': revision, 'publishedRevision': publishedRevision, 'published': published?.copy().toJson()});
    }
    if (path == '/api/v1/admin/catalog/groups') {
      return const AuthReply({'groups': [{'id': 'g1', 'name': 'Danh mục thử', 'active': true}]});
    }
    if (path == '/api/v1/admin/catalog/products/search') {
      return const AuthReply({'products': [{'id': 'p1', 'name': 'Sản phẩm thử', 'sku': 'SKU1', 'active': true}], 'nextOffset': null});
    }
    throw const AuthFailure('not_found', 404);
  }
}

HomeMap promotion() => {'id': 'promo', 'title': 'Fixture', 'enabled': true,
  'startAt': null, 'endAt': null, 'imageKey': fixtureImage, 'album': [fixtureImage], 'description': 'Fixture'};
HomeMap popup() => {'id': 'popup', 'title': 'Fixture', 'enabled': true,
  'startAt': null, 'endAt': null, 'imageKey': null, 'description': 'Fixture', 'buttonLabel': 'Xem',
  'cooldownSeconds': 60, 'action': {'type': 'promotion', 'targetId': 'promo'}};

Future<void> openPanel(WidgetTester tester, HomeFixture api) async {
  await tester.pumpWidget(MaterialApp(home: HomeAdminPanel(api: api, token: 'fixture.signed', sessionError: (_) => fail('session'),
    upload: (_, _) async => fixtureImage)));
  await tester.pumpAndSettle();
}
// ListView lazily removes off-screen controls. Scroll the outer vertical
// list (not the editable text field's internal scrollable), then lay out
// the new viewport before hitting the control. A missed tap must fail.
Future<void> reveal(WidgetTester tester, Finder finder, {double delta = 150}) async {
  if (finder.evaluate().isEmpty) {
    final outer = find.descendant(of: find.byType(ListView).first,
      matching: find.byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.down)).first;
    await tester.scrollUntilVisible(finder, delta, scrollable: outer);
    await tester.pumpAndSettle();
  }
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  expect(finder.hitTestable(), findsOneWidget, reason: 'Control must be visible and hit-testable: $finder');
}

Future<void> tapVisible(WidgetTester tester, Finder finder, {double delta = 150}) async {
  await reveal(tester, finder, delta: delta);
  await tester.tap(finder.hitTestable());
  await tester.pumpAndSettle();
}
void main() {
  test('transparent artwork can be saved for a popup, not a banner or promotion', () {
    final png = fixtureImage.replaceFirst('.jpg', '.png');
    final draft = HomeDraft.empty();
    draft.popups.add({...popup(), 'imageKey': png, 'description': '', 'buttonLabel': '', 'action': {'type': 'none'}});
    expect(draft.copy().popups.single['imageKey'], png);
    draft.promotions.add({...promotion(), 'imageKey': png});
    expect(draft.copy, throwsFormatException);
  });
  test('Vietnam time is independent of device zone and rejects invalid calendar dates', () {
    expect(homeParseVietnamTime('2026-12-03 00:30'), '2026-12-02T17:30:00.000Z');
    expect(homeVietnamTime('2026-12-02T17:30:00.000Z'), '2026-12-03 00:30');
    expect(homeParseVietnamTime(homeVietnamTime('2026-12-02T17:30:04.123Z')), '2026-12-02T17:30:04.123Z');
    expect(homeParseVietnamTime(''), isNull);
    expect(() => homeParseVietnamTime('2026-02-30 08:00'), throwsFormatException);
    expect(() => homeParseVietnamTime('2026-12-02 25:00'), throwsFormatException);
  });

  test('document validates limits and deletion clears inbound promo CTA without mutating published copy', () {
    final draft = HomeDraft.empty();
    draft.promotions.add(promotion());
    draft.popups.add(popup());
    final published = draft.copy();
    draft.deleteItem('promotions', 0);
    expect(draft.popups.single['action'], {'type': 'none'});
    expect(draft.popups.single['buttonLabel'], '');
    expect(published.promotions, hasLength(1));
    expect(published.popups.single['action'], {'type': 'promotion', 'targetId': 'promo'});
    expect(draft.copy().promotions, isEmpty);
    draft.featuredProductIds.addAll(['p1', 'p1']);
    expect(draft.copy, throwsFormatException);
    final bad = HomeDraft.empty();
    bad.promotions.add({...promotion(), 'startAt': '2026-12-03T00:00:00Z', 'endAt': '2026-12-02T00:00:00Z'});
    expect(bad.copy, throwsFormatException);
    final badImage = HomeDraft.empty();
    badImage.promotions.add({...promotion(), 'imageKey': 'https://example.invalid/image.jpg'});
    expect(badImage.copy, throwsFormatException);
  });

  test('client never publishes unsaved local changes and tracks exact revision', () async {
    final api = HomeFixture();
    final client = HomeAdminClient(api, 'fixture.signed');
    final initial = await client.load();
    final edited = initial.draft.copy()
      ..heroSlideSeconds = 8
      ..popupSlideSeconds = 3;
    final saved = await client.save(initial, edited);
    expect(saved.revision, 1);
    expect(api.published, isNull);
    expect(initial.draft.heroSlideSeconds, 5);
    final live = await client.publish(saved, clear: false);
    expect(live.publishedRevision, 2);
    expect(live.published!.heroSlideSeconds, 8);
    expect(live.published!.popupSlideSeconds, 3);
    expect(initial.draft.popupSlideSeconds, 5);
    final cleared = await client.publish(live, clear: true);
    expect(cleared.published, isNull);
    expect(cleared.draft.heroSlideSeconds, 8);
    expect(cleared.revision, 3);
  });

  testWidgets('admin toggles block, saves draft and explicitly confirms publish and unpublish', (tester) async {
    final api = HomeFixture();
    await openPanel(tester, api);
    await tapVisible(tester, find.text('Banner trang chủ'));
    await tapVisible(tester, find.text('Hiển thị khối'));
    expect(api.revision, 0);
    await tapVisible(tester, find.text('Lưu nháp'), delta: -150);
    expect(api.revision, 1);
    expect(api.draft.enabled('hero'), isTrue);
    expect(api.published, isNull);
    await tapVisible(tester, find.text('Xuất bản'));
    expect(find.text('Xuất bản trang chủ?'), findsOneWidget);
    expect(api.published, isNull);
    await tapVisible(tester, find.descendant(of: find.byType(AlertDialog), matching: find.text('Xuất bản')));
    expect(api.publishedRevision, 2);
    expect(api.published!.enabled('hero'), isTrue);
    await tapVisible(tester, find.text('Ngừng xuất bản'));
    await tapVisible(tester, find.descendant(of: find.byType(AlertDialog), matching: find.text('Ngừng xuất bản')));
    expect(api.published, isNull);
    expect(api.draft.enabled('hero'), isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('conflict preserves local edits, blocks writes and reload requires confirmation', (tester) async {
    final api = HomeFixture()..conflict = true;
    await openPanel(tester, api);
    await tapVisible(tester, find.text('Banner trang chủ'));
    await tapVisible(tester, find.text('Hiển thị khối'));
    await tapVisible(tester, find.text('Lưu nháp'), delta: -150);
    expect(find.text('Có thay đổi chưa lưu trên thiết bị.'), findsOneWidget);
    expect(find.textContaining('Cần tải lại'), findsOneWidget);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Lưu nháp')).onPressed, isNull);
    await tapVisible(tester, find.byTooltip('Tải lại nội dung'));
    expect(find.text('Tải lại nội dung?'), findsOneWidget);
    await tapVisible(tester, find.widgetWithText(FilledButton, 'Tải lại'));
    expect(find.text('Có thay đổi chưa lưu trên thiết bị.'), findsNothing);
    expect(api.revision, 0);
  });

  testWidgets('featured selector uses real catalog choices rather than raw ID entry', (tester) async {
    final api = HomeFixture();
    await openPanel(tester, api);
    final heading = find.text('Danh mục nổi bật');
    await tapVisible(tester, heading);
    final select = find.text('Chọn từ cửa hàng');
    await tapVisible(tester, select);
    await tapVisible(tester, find.text('Danh mục thử'));
    await reveal(tester, find.text('Danh mục thử'));
    await tapVisible(tester, find.text('Lưu nháp'), delta: -150);
    expect(api.draft.featuredCategoryIds, ['g1']);
    expect(api.methods, contains('GET /api/v1/admin/catalog/groups'));
  });

  testWidgets('admin preview shares the featured category grid without writes', (tester) async {
    final api = HomeFixture();
    api.draft.blocks.firstWhere((block) => block['kind'] == 'featuredCategories')['enabled'] = true;
    api.draft.featuredCategoryIds.add('g1');
    await openPanel(tester, api);
    await tapVisible(tester, find.text('Xem nháp'));
    expect(find.byType(FeaturedCategoryGrid), findsOneWidget);
    expect(find.byKey(const ValueKey('featured-category-g1')), findsOneWidget);
    expect(find.text('Danh mục thử'), findsOneWidget);
    expect(find.byIcon(Icons.category_outlined), findsOneWidget);
    expect(api.revision, 0);
    expect(api.methods.where((m) => m.startsWith('GET /api/v1/admin/catalog/groups')).length, 1);
    expect(tester.takeException(), isNull);
  });

  testWidgets('banner upload adds only to local draft until save', (tester) async {
    final api = HomeFixture();
    await openPanel(tester, api);
    await tapVisible(tester, find.text('Banner trang chủ'));
    await tapVisible(tester, find.text('Thêm mục'));
    await tester.enterText(find.byType(TextFormField).first, 'Banner thử');
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    await tapVisible(tester, find.text('Chọn ảnh'));
    expect(find.text('Đổi ảnh'), findsOneWidget);
    await tapVisible(tester, find.text('Lưu mục vào nháp'));
    expect(api.draft.banners, isEmpty);
    await tapVisible(tester, find.text('Lưu nháp'), delta: -150);
    expect(api.draft.banners.single['imageKey'], fixtureImage);
    expect(api.draft.banners.single['title'], 'Banner thử');
    expect(api.published, isNull);
  });

  testWidgets('homepage settings fit 320px with large text', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 720));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final api = HomeFixture();
    await tester.pumpWidget(MaterialApp(builder: (context, child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.8)), child: child!),
      home: HomeAdminPanel(api: api, token: 'fixture.signed', sessionError: (_) => fail('session'))));
    await tester.pumpAndSettle();
    final heading = find.text('Banner trang chủ');
    await tapVisible(tester, heading);
    await reveal(tester, find.text('Hiển thị khối'));
    expect(tester.takeException(), isNull);
  });
}
