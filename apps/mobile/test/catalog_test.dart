import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/catalog_panel.dart';
import 'package:tando/core/catalog_images.dart';
import 'package:tando/core/catalog_search.dart';
import 'package:tando/core/ordering_panel.dart';

class CatalogFixture implements AuthApi {
  static const group = {'id': 'g', 'name': 'Siro', 'active': true, 'sortOrder': 0};
  static const product = {'id': 'p', 'groupId': 'g', 'groupName': 'Siro',
    'name': 'Siro trái cây', 'sku': 'SIRO', 'unit': 'Chai', 'active': true,
    'priceVnd': 95000, 'minPriceVnd': 95000, 'maxPriceVnd': 110000,
    'hasVariants': true, 'imageKey': null};
  @override
  Future<AuthReply> call(String path, {String method = 'GET', Map<String, Object?>? body, String? token}) async {
    expect(token, 'fixture.signed');
    if (path == '/api/v1/catalog/groups') return const AuthReply({'groups': [group]});
    if (path == '/api/v1/catalog/products/search') {
      expect(method, 'POST');
      expect(body?['offset'], 0);
      return const AuthReply({'products': [product], 'nextOffset': null});
    }
    if (path == '/api/v1/catalog/products/p') {
      return const AuthReply({'product': {...product, 'description': 'Mô tả mẫu',
        'optionName1': 'Hương vị', 'optionName2': null,
        'variants': [
          {'id': 'a', 'sku': 'SIRO-A', 'value1': 'Dâu', 'value2': '', 'priceVnd': 95000},
          {'id': 'b', 'sku': 'SIRO-B', 'value1': 'Đào', 'value2': '', 'priceVnd': 110000},
        ]}});
    }
    throw const AuthFailure('not_found', 404);
  }
}

class LongGroupCatalogFixture extends CatalogFixture {
  LongGroupCatalogFixture(this.name);
  final String name;
  @override
  Future<AuthReply> call(String path, {String method = 'GET', Map<String,Object?>? body, String? token}) async {
    if (path == '/api/v1/catalog/groups') {
      return AuthReply({'groups': [{...CatalogFixture.group, 'name': name}]});
    }
    return super.call(path, method: method, body: body, token: token);
  }
}

class GridCatalogFixture extends CatalogFixture {
  @override
  Future<AuthReply> call(String path, {String method = 'GET', Map<String, Object?>? body, String? token}) async {
    if (path == '/api/v1/catalog/products/search') {
      final offset = body?['offset'];
      return AuthReply({'products': offset == 0 ? [
        {...CatalogFixture.product, 'sku': 'TD-FAM-AABBCCDDEEFF'},
        {...CatalogFixture.product, 'id': 'p2', 'sku': 'FIXTURE-SECOND',
          'name': 'Sản phẩm thử với tên rất dài trên màn hình điện thoại',
          'hasVariants': false, 'minPriceVnd': 12000, 'maxPriceVnd': 12000},
      ] : [
        {...CatalogFixture.product, 'id': 'p3', 'sku': 'FIXTURE-THIRD',
          'name': 'Sản phẩm trang hai'},
      ], 'nextOffset': offset == 0 ? 2 : null});
    }
    return super.call(path, method: method, body: body, token: token);
  }
}

class SearchCatalogFixture extends CatalogFixture {
  int indexReads=0;
  Completer<void>? indexGate;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token}) async {
    if(path=='/api/v1/catalog/search-index'){
      indexReads++;
      final gate=indexGate;
      if(gate!=null)await gate.future;
      return AuthReply({'products':[
        {...CatalogFixture.product,'groupActive':true,
          'sellableMinPriceVnd':95000,'sellableMaxPriceVnd':110000,
          'searchVariants':[
            {'sku':'SIRO-A','value1':'Dâu','value2':'','active':true,'priceVnd':95000},
            {'sku':'SIRO-B','value1':'Đào','value2':'','active':true,'priceVnd':110000},
          ]},
        {...CatalogFixture.product,'id':'other','name':'Siro đào','sku':'OTHER','hasVariants':false,
          'groupActive':true,'sellableMinPriceVnd':95000,'sellableMaxPriceVnd':95000,
          'searchVariants':[]},
      ],'nextCursor':null});
    }
    return super.call(path,method:method,body:body,token:token);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const ui = MethodChannel('vn.tando/ui');
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ui, (_) async => null);
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ui, null);
  });
  testWidgets('customer catalog filters retain a 70/30 row and truncate long names in both modes', (tester) async {
    await tester.binding.setSurfaceSize(const Size(360, 720));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    const longName = 'Danh mục sản phẩm có tên rất dài để thử thu gọn';
    for (final quick in [false,true]) {
      final api=LongGroupCatalogFixture(longName);
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: CatalogPanel(
        admin:false, quick: quick, api: api, token: 'fixture.signed',
        initialGroupId: 'g', sessionError: (_) => fail('unexpected auth failure')))));
      await tester.pumpAndSettle();
      final search = find.byType(CatalogSearchField);
      final category = find.byType(DropdownButtonFormField<String>);
      final a = tester.getRect(search), b = tester.getRect(category);
      expect(a.width / (a.width + b.width), closeTo(.7, .001));
      expect(a.top, b.top);
      expect(a.height, b.height);
      expect(b.left - a.right, 8);
      expect(tester.widget<DropdownButtonFormField<String>>(category).initialValue, 'g');
      final label = tester.widget<Text>(find.text(longName));
      expect(label.maxLines, 1);
      expect(label.overflow, TextOverflow.ellipsis);
      await tester.tap(category);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Tất cả').last);
      await tester.pumpAndSettle();
      expect(tester.widget<DropdownButtonFormField<String>>(category).initialValue, '');
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
    }
  });

  testWidgets('admin toolbar fits a narrow phone, filters on apply only and hides owner actions for staff',(tester)async{
    await tester.binding.setSurfaceSize(const Size(320,720));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    const name='Danh mục có tên rất dài để kiểm tra bố cục';
    final api=AdminCatalogFixture()..groups.add({'id':'g','name':name,'active':true,'line':'NOTEBOOK'});
    Widget page(bool staff)=>MaterialApp(home:Scaffold(body:CatalogPanel(key:ValueKey(staff),
      admin:true,readOnly:staff,api:api,token:'fixture.signed',initialGroupId:'g',
      sessionError:(_)=>fail('unexpected auth failure'))));
    await tester.pumpWidget(page(false));await tester.pumpAndSettle();
    final search=find.byType(CatalogSearchField),filter=find.byTooltip('Lọc sản phẩm'),
      create=find.byTooltip('Thêm sản phẩm'),menu=find.byTooltip('Thao tác sản phẩm');
    expect(find.byType(DropdownButtonFormField<String>),findsNothing);
    for(final action in [filter,create,menu]){
      expect(tester.getCenter(action).dy,closeTo(tester.getCenter(search).dy,1));
      expect(tester.getSize(action).width,greaterThanOrEqualTo(48));
    }
    expect(find.text(name),findsOneWidget);
    await tester.tap(filter);await tester.pumpAndSettle();
    final category=find.byType(DropdownButtonFormField<String>);
    expect(tester.widget<DropdownButtonFormField<String>>(category).initialValue,'g');
    await tester.tap(find.text('Đặt lại'));await tester.pumpAndSettle();
    expect(tester.widget<DropdownButtonFormField<String>>(category).initialValue,'');
    await tester.tap(find.byTooltip('Đóng bộ lọc'));await tester.pumpAndSettle();
    expect(find.text(name),findsOneWidget);
    await tester.tap(menu);await tester.pumpAndSettle();
    expect(find.text('Thêm danh mục'),findsOneWidget);
    expect(find.text('Sửa danh mục đang chọn'),findsOneWidget);
    expect(find.text('Nhập danh mục Excel (CSV)'),findsOneWidget);
    expect(find.text('Nhập bảng giá'),findsOneWidget);
    await tester.tapAt(const Offset(4,4));await tester.pumpAndSettle();
    await tester.tap(filter);await tester.pumpAndSettle();
    await tester.tap(find.text('Đặt lại'));await tester.pumpAndSettle();
    await tester.tap(find.text('Áp dụng'));await tester.pumpAndSettle();
    expect(find.byTooltip('Xóa bộ lọc'),findsNothing);
    await tester.tap(filter);await tester.pumpAndSettle();
    expect(tester.widget<DropdownButtonFormField<String>>(category).initialValue,'');
    await tester.tap(find.byTooltip('Đóng bộ lọc'));await tester.pumpAndSettle();
    await tester.pumpWidget(page(true));await tester.pumpAndSettle();
    expect(filter,findsOneWidget);expect(create,findsNothing);expect(menu,findsNothing);
    expect(tester.takeException(),isNull);
  });

  testWidgets('customer typed search still works when the index is unavailable', (tester) async {
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(admin:false,quick:true,
      api:CatalogFixture(),token:'fixture.signed',sessionError:(_)=>fail('unexpected auth failure')))));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField),'Siro');
    await tester.pump(const Duration(milliseconds:250));
    await tester.pumpAndSettle();
    expect(find.text('Siro trái cây'),findsOneWidget);
    expect(find.text('Thử tìm nhanh'),findsOneWidget);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('quick order searches automatically and exposes matching real SKU and clear', (tester) async {
    final api=SearchCatalogFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(admin:false,quick:true,api:api,
      token:'fixture.signed',sessionError:(_)=>fail('unexpected auth failure'),onAdd:(_)async{}))));
    await tester.pumpAndSettle();
    final input=find.byType(TextField);
    await tester.enterText(input,'siro');
    await tester.pump(const Duration(milliseconds:100));
    await tester.enterText(input,'SIRO-B');
    await tester.pump(const Duration(milliseconds:250));
    await tester.pumpAndSettle();
    expect(api.indexReads,1);
    expect(find.text('Siro trái cây'),findsOneWidget);
    expect(find.descendant(of:find.byType(ListTile),matching:find.textContaining('SIRO-B')),findsOneWidget);
    expect(find.text('110.000đ / Chai'),findsOneWidget);
    expect(find.text('Siro đào'),findsNothing);
    expect(find.byType(DropdownButtonFormField<String>),findsOneWidget);
    await tester.tap(find.byTooltip('Xóa tìm kiếm'));
    await tester.pumpAndSettle();
    expect(find.textContaining('SIRO-B'),findsNothing);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('customer clears cold search immediately and reuses index for latest query', (tester) async {
    final api=SearchCatalogFixture()..indexGate=Completer<void>();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(admin:false,quick:true,api:api,
      token:'fixture.signed',sessionError:(_)=>fail('unexpected auth failure')))));
    await tester.pumpAndSettle();
    final input=find.byType(TextField);
    await tester.enterText(input,'SIRO-A');
    await tester.pump(const Duration(milliseconds:250));
    await tester.pump();
    expect(api.indexReads,1);
    await tester.tap(find.byTooltip('Xóa tìm kiếm'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:250));
    await tester.pump();
    expect(find.byType(LinearProgressIndicator),findsNothing);
    expect(find.text('Siro trái cây'),findsOneWidget);
    expect(api.indexGate!.isCompleted,isFalse);
    await tester.enterText(input,'SIRO-B');
    await tester.pump(const Duration(milliseconds:250));
    await tester.pump();
    expect(api.indexReads,1);
    api.indexGate!.complete();
    await tester.pumpAndSettle();
    expect(find.text('110.000đ / Chai'),findsOneWidget);
    expect(find.descendant(of:find.byType(ListTile),matching:find.textContaining('SIRO-B')),findsOneWidget);
    expect(api.indexReads,1);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test('price formatting and image reference whitelist', () {
    expect(money(95000), '95.000đ');
    expect(CatalogImages.valid('550e8400-e29b-41d4-a716-446655440000.jpg'), isTrue);
    expect(CatalogImages.valid('https://example.invalid/a.jpg'), isFalse);
    expect(CatalogImages.valid('../admin/signing'), isFalse);
  });

  test('catalog cards show distinct base and carton prices with no duplicate fallback',(){
    final book=<String,dynamic>{'unit':'Quyển','productLine':'NOTEBOOK','retailOrderable':false,
      'minPriceVnd':980000,'maxPriceVnd':980000,'minUnitPriceVnd':9800,'maxUnitPriceVnd':9800,
      'packPrices':{'Thùng':{'min':980000,'max':980000}}};
    expect(catalogDisplayPrices(book),'Tham khảo: 9.800đ / Quyển\nThùng: 980.000đ');
    expect(catalogDisplayPrices({...book,'minUnitPriceVnd':null,'maxUnitPriceVnd':null}),'Thùng: 980.000đ');
    expect(catalogDisplayPrices({...book}..remove('minUnitPriceVnd')..remove('maxUnitPriceVnd')),'Thùng: 980.000đ');
    expect(catalogDisplayPrices({...book,'minPriceVnd':null,'maxPriceVnd':null,'minUnitPriceVnd':null,
      'maxUnitPriceVnd':null,'packPrices':null}),'Chờ duyệt xem giá');
    expect(catalogDisplayPrices({...book,'unit':'Chiếc','productLine':'STATIONERY','retailOrderable':true,
      'minUnitPriceVnd':5000,'maxUnitPriceVnd':5000}),'5.000đ / Chiếc\nThùng: 980.000đ');
  });

  test('stationery box prices retain the independent pack price',(){
    final base=<String,dynamic>{'id':'p','productLine':'STATIONERY','unit':'Cái','hasVariants':false,
      'retailOrderable':true,'minUnitPriceVnd':5000,'maxUnitPriceVnd':5000};
    final pack={'productId':'box','baseVariantId':null,'sku':'P-HOP','unit':'Hộp','unitsPerCarton':12,'priceVnd':54000};
    expect(catalogDisplayPrices({...base,'packs':[pack]}),'5.000đ / Cái\nHộp: 54.000đ');
    expect(catalogDisplayPrices({...base,'retailOrderable':false,'packPrices':{'Hộp':{'min':54000,'max':54000}}}),
      'Tham khảo: 5.000đ / Cái\nHộp: 54.000đ');
    expect(()=>catalogDisplayPrices({...base,'productLine':'NOTEBOOK','packs':[pack]}),throwsA(isA<AuthFailure>()));
  });

  test('carton notes remain informational and exact-SKU scoped', () {
    final p = <String, dynamic>{'hasVariants': true,
      'description': 'Thông tin mẫu\nSKU FIXTURE-A: 1 thùng: 6 chai\nSKU FIXTURE-B: 1 thùng: 12 chai'};
    expect(catalogDescription(p), 'Thông tin mẫu');
    expect(catalogPackNote(p, 'FIXTURE-A'), '1 thùng: 6 chai');
    expect(catalogPackNote(p, 'FIXTURE-B'), '1 thùng: 12 chai');
    expect(catalogPackNote(p, 'OTHER'), isEmpty);
    expect(catalogPackNote(p), isEmpty);
    expect(catalogPackNote({'description': '1 thùng: 12 chai'}), '1 thùng: 12 chai');
    expect(internalCatalogSku('TD-FAM-AABBCCDDEEFF'), isTrue);
    expect(internalCatalogSku('FIXTURE-A'), isFalse);
  });

  testWidgets('customer browsing uses two portrait tappable cards and themed prices on narrow phones', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final scheme = ColorScheme.fromSeed(seedColor: const Color(0xFF18764C));
    await tester.pumpWidget(MaterialApp(theme: ThemeData(colorScheme: scheme),
      builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(
        textScaler: const TextScaler.linear(1.8)), child: child!),
      home: Scaffold(body: CatalogPanel(admin: false, api: GridCatalogFixture(),
        token: 'fixture.signed', sessionError: (_) => fail('unexpected auth failure')))));
    await tester.pumpAndSettle();
    final first = find.byKey(const ValueKey('catalog-card-p'));
    final second = find.byKey(const ValueKey('catalog-card-p2'));
    expect(tester.getTopLeft(first).dy, tester.getTopLeft(second).dy);
    expect(tester.getTopLeft(second).dx, greaterThan(tester.getTopLeft(first).dx));
    final preview = find.byKey(const ValueKey('catalog-preview-p'));
    expect(tester.getSize(preview).width, greaterThan(120));
    expect(tester.getSize(preview).height, closeTo(tester.getSize(preview).width * 4 / 3, 1));
    final price = tester.widget<Text>(find.text('95.000đ – 110.000đ / Chai'));
    expect(price.style?.color, scheme.primary);
    final name=find.descendant(of:first,matching:find.text('Siro trái cây'));
    final cardPrice=find.descendant(of:first,matching:find.text('95.000đ – 110.000đ / Chai'));
    expect(tester.getTopLeft(cardPrice).dy-tester.getBottomLeft(name).dy,lessThanOrEqualTo(6));
    expect(find.textContaining('TD-FAM-'), findsNothing);
    expect(find.byTooltip('Thêm nhanh'), findsNothing);
    expect(tester.takeException(), isNull);
    await tester.tap(preview);
    await tester.pumpAndSettle();
    expect(find.byType(ProductCartDialog), findsOneWidget);
    expect(find.text('SIRO-A'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('photo grid keeps next-page control and quick ordering retains compact list', (tester) async {
    Widget panel(bool quick) => MaterialApp(home: Scaffold(body: CatalogPanel(
      key: ValueKey(quick), admin: false, quick: quick, api: GridCatalogFixture(),
      token: 'fixture.signed', sessionError: (_) => fail('unexpected auth failure'),
      onAdd: (_) async {})));
    await tester.pumpWidget(panel(false));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.text('Xem thêm'), 200,
      scrollable: find.descendant(of: find.byType(CustomScrollView), matching: find.byType(Scrollable)));
    await tester.ensureVisible(find.text('Xem thêm'));
    await tester.pumpAndSettle();
    expect(find.text('Xem thêm').hitTestable(),findsOneWidget);
    await tester.tap(find.text('Xem thêm').hitTestable());
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.text('Sản phẩm trang hai'), 200,
      scrollable: find.descendant(of: find.byType(CustomScrollView), matching: find.byType(Scrollable)));
    expect(find.text('Sản phẩm trang hai'), findsOneWidget);
    expect(find.text('Xem thêm'), findsNothing);
    await tester.pumpWidget(panel(true));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('catalog-card-p')), findsNothing);
    expect(find.byTooltip('Thêm nhanh'), findsNWidgets(2));
    expect(tester.takeException(), isNull);
  });

  testWidgets('customer product detail popup shows description and each variant price', (tester) async {
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: CatalogPanel(
      admin: false, api: CatalogFixture(), token: 'fixture.signed', sessionError: (_) => fail('unexpected auth failure'),
    ))));
    await tester.pumpAndSettle();
    expect(find.text('Siro trái cây'), findsOneWidget);
    expect(find.textContaining('95.000đ – 110.000đ'), findsOneWidget);
    await tester.ensureVisible(find.text('Siro trái cây'));
    await tester.tap(find.text('Siro trái cây'));
    await tester.pumpAndSettle();
    final description=find.text('Thông tin sản phẩm');
    await tester.ensureVisible(description);
    await tester.tap(description);await tester.pumpAndSettle();
    expect(find.text('Mô tả mẫu'), findsOneWidget);
    expect(find.text('Dâu'), findsOneWidget);
    expect(find.text('Chủ đề: Đào'), findsOneWidget);
    expect(find.text('95.000đ / Chai'), findsOneWidget);
    expect(find.text('110.000đ / Chai'), findsOneWidget);
    expect(find.text('Đóng'), findsOneWidget);
  });
  testWidgets('admin adds product with no groups and creates a group inside the same draft', (tester) async {
    final api=AdminCatalogFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(
      admin:true,api:api,token:'fixture.signed',sessionError:(_)=>fail('unexpected auth failure'),
    ))));
    await tester.pumpAndSettle();
    final addProduct=find.byTooltip('Thêm sản phẩm');
    expect(addProduct,findsOneWidget);
    await tester.tap(addProduct);
    await tester.pumpAndSettle();
    expect(find.text('Chưa có danh mục. Tạo danh mục mới để lưu sản phẩm.'),findsOneWidget);
    Finder input(String label)=>find.byWidgetPredicate((w)=>w is TextField&&w.decoration?.labelText==label);
    await tester.ensureVisible(input('Tên sản phẩm'));
    await tester.enterText(input('Tên sản phẩm'),'Sản phẩm thử');
    await tester.ensureVisible(find.text('Tạo danh mục mới'));
    await tester.tap(find.text('Tạo danh mục mới'));
    await tester.pumpAndSettle();
    expect(input('Tên danh mục'),findsOneWidget);
    expect(find.text('Icon danh mục'),findsOneWidget);
    expect(find.text('Chọn icon'),findsOneWidget);
    expect(find.byTooltip('Bỏ icon'),findsOneWidget);
    await tester.enterText(input('Tên danh mục'),'Danh mục thử');
    await tester.ensureVisible(input('Mã danh mục'));
    await tester.enterText(input('Mã danh mục'),'F01');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    final lineField=find.byKey(const ValueKey('catalog-group-line'));
    expect(lineField,findsOneWidget);
    await tester.ensureVisible(lineField);await tester.tap(lineField);await tester.pumpAndSettle();
    await tester.tap(find.text('VPP').last);await tester.pumpAndSettle();
    expect(tester.state<FormFieldState<String>>(lineField).value,'STATIONERY');
    await tester.tap(find.widgetWithText(FilledButton,'Lưu'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog),findsOneWidget);
    final productGroup = find.descendant(of: find.byType(AlertDialog),
      matching: find.byType(DropdownButtonFormField<String>));
    expect(productGroup, findsOneWidget);
    expect(tester.state<FormFieldState<String>>(productGroup).value, 'new-group');
    expect(tester.widget<TextField>(input('Tên sản phẩm')).controller!.text,'Sản phẩm thử');
    for(final entry in {'Mã sản phẩm':'SKU-TEST','Đơn vị tính':'Chai','Giá mặc định (đ)':'12000'}.entries){
      await tester.ensureVisible(input(entry.key));
      await tester.enterText(input(entry.key),entry.value);
      await tester.pumpAndSettle();
    }
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    final saveProduct = find.descendant(of: find.byType(AlertDialog),
      matching: find.widgetWithText(FilledButton, 'Lưu sản phẩm'));
    expect(saveProduct, findsOneWidget);
    await tester.ensureVisible(saveProduct);
    await tester.tap(saveProduct);
    await tester.pumpAndSettle();
    expect(api.groups.single['line'],'STATIONERY');
    expect(api.groups.single['code'],'F01');
    expect(api.saved?['groupId'],'new-group');
    expect(api.saved?['name'],'Sản phẩm thử');
    expect(api.saved?['showUnitPrice'],true);
    expect(find.byType(AlertDialog),findsNothing);
  });

  testWidgets('category icon conflict reloads the entire group before any retry',(tester)async{
    final api=CategoryIconConflictFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(
      admin:true,api:api,token:'fixture.signed',initialGroupId:'g',sessionError:(_)=>fail('unexpected auth failure'),
    ))));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Thao tác sản phẩm'));await tester.pumpAndSettle();
    await tester.tap(find.text('Sửa danh mục đang chọn'));await tester.pumpAndSettle();
    final name=find.byWidgetPredicate((w)=>w is TextField&&w.decoration?.labelText=='Tên danh mục');
    final save=find.widgetWithText(FilledButton,'Lưu');
    await tester.enterText(name,'Tên nháp');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Bỏ icon'));await tester.pumpAndSettle();
    await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(1));
    expect(api.detailReads,1);
    expect(api.writes.first['expectedIconKey'],CategoryIconConflictFixture.oldIcon);
    expect(api.writes.first['iconKey'],isNull);
    expect(tester.widget<TextField>(name).controller!.text,'Tên mới');
    expect(find.textContaining('Đã tải dữ liệu mới'),findsOneWidget);
    expect(tester.widget<SwitchListTile>(find.widgetWithText(SwitchListTile,'Đang kinh doanh')).value,isFalse);
    // No automatic reapplication of the deletion or other stale fields.
    await tester.tap(find.byTooltip('Bỏ icon'));await tester.pumpAndSettle();
    await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(2));
    expect(api.writes.last['expectedIconKey'],CategoryIconConflictFixture.newIcon);
    expect(api.writes.last['iconKey'],isNull);
    expect(api.writes.last['name'],'Tên mới');
    expect(api.writes.last['active'],isFalse);
    expect(api.writes.last['line'],'STATIONERY');
    expect(find.byType(AlertDialog),findsNothing);
  });

  testWidgets('lost icon save response reconciles committed removal before another edit',(tester)async{
    final api=CategoryIconConflictFixture(ambiguous:true);
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(
      admin:true,api:api,token:'fixture.signed',initialGroupId:'g',sessionError:(_)=>fail('unexpected auth failure'),
    ))));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Thao tác sản phẩm'));await tester.pumpAndSettle();
    await tester.tap(find.text('Sửa danh mục đang chọn'));await tester.pumpAndSettle();
    final save=find.widgetWithText(FilledButton,'Lưu');
    final clear=find.byTooltip('Bỏ icon');
    await tester.tap(clear);await tester.pumpAndSettle();
    await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(1));
    expect(api.detailReads,1);
    expect(find.textContaining('Đã tải dữ liệu mới'),findsOneWidget);
    expect(tester.widget<IconButton>(find.byWidgetPredicate((w)=>w is IconButton&&w.tooltip=='Bỏ icon')).onPressed,isNull);
    await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(2));
    expect(api.writes.last.containsKey('iconKey'),isFalse);
    expect(api.writes.last.containsKey('expectedIconKey'),isFalse);
    expect(find.byType(AlertDialog),findsNothing);
  });

  testWidgets('price conflict reloads current prices and setting while keeping unrelated draft edits',(tester)async{
    final api=VisibilityConflictFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(
      admin:true,api:api,token:'fixture.signed',sessionError:(_)=>fail('unexpected session failure')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Mặt hàng thử'));
    await tester.pumpAndSettle();
    Finder input(String label)=>find.byWidgetPredicate((w)=>w is TextField&&w.decoration?.labelText==label);
    final name=input('Tên sản phẩm');
    await tester.ensureVisible(name);
    await tester.enterText(name,'Tên đang sửa');
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    final toggle=find.byKey(const ValueKey('catalog-show-unit-price'));
    final save=find.widgetWithText(FilledButton,'Lưu sản phẩm');
    await tester.ensureVisible(toggle);await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(toggle).value,isTrue);
    await tester.tap(toggle);await tester.pumpAndSettle();
    await tester.ensureVisible(save);await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(1));
    expect(api.writes.first['expectedShowUnitPrice'],true);
    expect(api.writes.first['showUnitPrice'],false);
    expect(api.writes.first['expectedPriceRevision'],'a');
    expect(api.detailReads,2);
    expect(find.byType(AlertDialog),findsOneWidget);
    expect(tester.widget<TextField>(name).controller!.text,'Tên đang sửa');
    expect(tester.widget<SwitchListTile>(toggle).value,isFalse);
    expect(tester.widget<TextField>(input('Giá mặc định (đ)')).controller!.text,'12000');
    // No automatic replay of a stale visibility change. The second save
    // preserves the latest setting and commits the user's other draft edits.
    await tester.ensureVisible(save);await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(2));
    expect(api.writes.last.containsKey('showUnitPrice'),isFalse);
    expect(api.writes.last.containsKey('expectedShowUnitPrice'),isFalse);
    expect(api.writes.last['name'],'Tên đang sửa');
    expect(api.writes.last['priceVnd'],12000);
    expect(api.writes.last['expectedPriceRevision'],'b');
    expect(find.byType(AlertDialog),findsNothing);
  });

  testWidgets('pack conflict refreshes expected values without discarding product name',(tester)async{
    await tester.binding.setSurfaceSize(const Size(800,1200));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    final api=VisibilityConflictFixture(packConflict:true);
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(
      admin:true,api:api,token:'fixture.signed',sessionError:(_)=>fail('unexpected session failure')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Mặt hàng thử'));await tester.pumpAndSettle();
    Finder input(String label)=>find.byWidgetPredicate((w)=>w is TextField&&w.decoration?.labelText==label);
    final name=input('Tên sản phẩm'), price=input('Giá quy cách (đ)');
    final save=find.widgetWithText(FilledButton,'Lưu sản phẩm');
    await tester.ensureVisible(name);await tester.enterText(name,'Tên mới');
    await tester.ensureVisible(price);await tester.enterText(price,'55000');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    await tester.ensureVisible(save);await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(1));
    expect((api.writes.first['packChanges'] as List).single['expectedPriceVnd'],50000);
    expect(tester.widget<TextField>(name).controller!.text,'Tên mới');
    expect(tester.widget<TextField>(price).controller!.text,'60000');
    await tester.ensureVisible(price);await tester.enterText(price,'65000');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    await tester.ensureVisible(save);await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(2));
    expect((api.writes.last['packChanges'] as List).single['expectedPriceVnd'],60000);
    expect(api.writes.last['name'],'Tên mới');
    expect(find.byType(AlertDialog),findsNothing);
  });

  testWidgets('ambiguous save cannot resend until editor is closed and catalog reloaded',(tester)async{
    final api=VisibilityConflictFixture(ambiguous:true);
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:CatalogPanel(
      admin:true,api:api,token:'fixture.signed',sessionError:(_)=>fail('unexpected session failure')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Mặt hàng thử'));await tester.pumpAndSettle();
    final save=find.widgetWithText(FilledButton,'Lưu sản phẩm');
    await tester.ensureVisible(save);await tester.tap(save);await tester.pumpAndSettle();
    expect(api.writes,hasLength(1));
    expect(tester.widget<FilledButton>(save).onPressed,isNull);
    await tester.tap(find.text('Đóng để kiểm tra'));await tester.pumpAndSettle();
    expect(find.byType(AlertDialog),findsNothing);
    expect(api.writes,hasLength(1));
  });

  testWidgets('theme preview is large on the left, resets gallery and never borrows another cover',(tester)async{
    await tester.binding.setSurfaceSize(const Size(390,820));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    const first='550e8400-e29b-41d4-a716-446655440000.jpg';
    const second='550e8400-e29b-41d4-a716-446655440001.jpg';
    const third='550e8400-e29b-41d4-a716-446655440002.jpg';
    final p=<String,dynamic>{...CatalogFixture.product,'imageKey':first,'variants':[
      {'id':'a','sku':'A','value1':'Chủ đề A','imageKey':first,'galleryKeys':[first,second],'priceVnd':95000},
      {'id':'b','sku':'B','value1':'Chủ đề B','imageKey':third,'priceVnd':110000},
      {'id':'c','sku':'C','value1':'Chủ đề C','priceVnd':110000},
    ]};
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Builder(builder:(ctx)=>TextButton(
      onPressed:()=>showProductSheet(ctx,product:p,sessionError:(_)=>fail('unexpected auth failure')),
      child:const Text('Mở'))))));
    await tester.tap(find.text('Mở'));await tester.pumpAndSettle();
    final preview=find.byKey(const ValueKey('theme-preview-0'));
    expect(tester.widget<CatalogImage>(preview).imageKey,first);
    expect(tester.getSize(preview).height,closeTo(tester.getSize(preview).width*4/3,1));
    expect(tester.getSize(preview).width,greaterThan(168));
    expect(tester.getRect(preview).right,lessThan(tester.getRect(find.byKey(const ValueKey('product-preview-name'))).left));
    expect(find.text('1 / 2 · Vuốt ngang'),findsOneWidget);
    await tester.drag(preview,const Offset(-180,0));await tester.pumpAndSettle();
    expect(tester.widget<CatalogImage>(find.byKey(const ValueKey('theme-preview-1'))).imageKey,second);
    expect(find.text('2 / 2 · Vuốt ngang'),findsOneWidget);
    final selector=find.byKey(const ValueKey('theme-selector'));
    Future<void> choose(String id)async{
      await tester.ensureVisible(selector);await tester.tap(selector);await tester.pumpAndSettle();
      final option=find.byKey(ValueKey('theme-$id'));
      await tester.ensureVisible(option);await tester.tap(option);await tester.pumpAndSettle();
    }
    await choose('b');
    expect(tester.widget<CatalogImage>(preview).imageKey,third);
    expect(find.text('110.000đ'),findsOneWidget);
    await choose('c');
    expect(tester.widget<CatalogImage>(preview).imageKey,isNull);
    await choose('a');
    expect(tester.widget<CatalogImage>(preview).imageKey,first);
    expect(find.text('1 / 2 · Vuốt ngang'),findsOneWidget);
    expect(tester.takeException(),isNull);
  });

  test('cart add merges same variant, preserves other lines and sends no price', () async {
    final api = CartFixture();
    await OrderingClient(api,'fixture.signed').add([
      {'productId':'p','variantId':'a','quantity':2},
      {'productId':'p','variantId':'b','quantity':1},
    ]);
    expect(api.written, {
      'version':'rev','items':[
        {'productId':'p','variantId':'a','quantity':3},
        {'productId':'p','variantId':'b','quantity':1},
      ],
    });
  });
  testWidgets('mixed retail and pack selections preserve distinct product and variant IDs',(tester)async{
    final p=<String,dynamic>{...CatalogFixture.product,'variants':[
      {'id':'a','sku':'SIRO-A','value1':'Dâu','value2':'','priceVnd':95000,'active':true},
      {'id':'b','sku':'SIRO-B','value1':'Đào','value2':'','priceVnd':110000,'active':true},
    ],'packs':[
      {'productId':'pa','baseVariantId':'a','sku':'PACK-A','unit':'Thùng','unitsPerCarton':6,'priceVnd':500000},
      {'productId':'pb','baseVariantId':'b','sku':'PACK-B','unit':'Hộp','unitsPerCarton':3,'priceVnd':300000},
    ]};
    List<Map<String,Object?>>? added;
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Builder(builder:(ctx)=>TextButton(
      onPressed:()=>showProductSheet(ctx,product:p,
        onAdd:(items)async{added=items;},sessionError:(_)=>fail('unexpected auth failure')),
      child:const Text('Mở'))))));
    await tester.tap(find.text('Mở'));await tester.pumpAndSettle();
    final plus=find.byTooltip('Tăng số lượng',skipOffstage:false);
    expect(plus,findsNWidgets(4));
    for(final index in [0,1,3]){
      await tester.ensureVisible(plus.at(index));
      await tester.tap(plus.at(index));await tester.pumpAndSettle();
    }
    await tester.tap(find.text('Thêm vào giỏ'));await tester.pumpAndSettle();
    expect(added,[
      {'productId':'p','variantId':'a','quantity':1},
      {'productId':'pa','variantId':null,'quantity':1},
      {'productId':'pb','variantId':null,'quantity':1},
    ]);
  });
  testWidgets('customer can choose several variant quantities in one detail dialog', (tester) async {
    List<Map<String,Object?>>? added;
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: CatalogPanel(
      admin:false,api:CatalogFixture(),token:'fixture.signed',sessionError:(_)=>fail('unexpected auth failure'),
      onAdd:(items) async {added=items;},
    ))));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Siro trái cây'));
    await tester.tap(find.text('Siro trái cây'));
    await tester.pumpAndSettle();
    final plus=find.byTooltip('Tăng số lượng');
    expect(plus,findsNWidgets(2));
    await tester.ensureVisible(plus.first);
    await tester.tap(plus.first);
    await tester.pumpAndSettle();
    final selector=find.byKey(const ValueKey('theme-selector'));
    await tester.ensureVisible(selector);await tester.tap(selector);await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('theme-b')));await tester.pumpAndSettle();
    await tester.ensureVisible(plus.last);
    await tester.tap(plus.last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Thêm vào giỏ'));
    await tester.pumpAndSettle();
    expect(added,[
      {'productId':'p','variantId':'a','quantity':1},
      {'productId':'p','variantId':'b','quantity':1},
    ]);
  });

}

class CartFixture implements AuthApi {
  Map<String,Object?>? written;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token}) async {
    expect(path,'/api/v1/me/cart');
    expect(token,'fixture.signed');
    if(method=='PUT') written=body;
    return const AuthReply({'cart':{'version':'rev','totalVnd':95000,'lines':[
      {'productId':'p','variantId':'a','quantity':1,'unitPriceVnd':95000},
    ]}});
  }
}

class AdminCatalogFixture implements AuthApi {
  final groups=<Map<String,dynamic>>[];
  Map<String,Object?>? saved;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    expect(token,'fixture.signed');
    if(path=='/api/v1/admin/catalog/groups'){
      if(method=='POST'){
        final group=<String,dynamic>{'id':'new-group',...body!};
        groups.add(group);
        return AuthReply({'group':group});
      }
      return AuthReply({'groups':List.of(groups)});
    }
    if(path=='/api/v1/admin/catalog/products/search')return const AuthReply({'products':[],'nextOffset':null});
    if(path=='/api/v1/admin/catalog/products'&&method=='POST'){
      saved=Map.of(body!);
      return const AuthReply({'product':{'id':'new-product'}});
    }
    throw const AuthFailure('not_found',404);
  }
}

class VisibilityConflictFixture implements AuthApi {
  VisibilityConflictFixture({this.packConflict=false,this.ambiguous=false});
  final bool packConflict,ambiguous;
  int detailReads=0;
  final writes=<Map<String,Object?>>[];
  static const product=<String,dynamic>{'id':'p','groupId':'g','groupName':'Vở','sku':'BOOK',
    'name':'Mặt hàng thử','unit':'Quyển','priceVnd':9800,'minPriceVnd':9800,'maxPriceVnd':9800,
    'active':true,'retailEnabled':false,'hasVariants':false,'variants':[],'description':'','imageKey':null,'showUnitPrice':true};
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    expect(token,'fixture.signed');
    if(path=='/api/v1/admin/catalog/groups'){
      return const AuthReply({'groups':[
        {'id':'g','name':'Vở','active':true,'line':'NOTEBOOK','sortOrder':0}
      ]});
    }
    if(path=='/api/v1/admin/catalog/products/search')return const AuthReply({'products':[product],'nextOffset':null});
    if(path=='/api/v1/admin/catalog/products/p'){
      if(method=='GET'){
        detailReads++;
        return AuthReply({'product':{...product,'showUnitPrice':packConflict||detailReads==1,
          'priceRevision':packConflict||detailReads==1?'a':'b',
          'priceVnd':packConflict||detailReads==1?9800:12000,
          'adminPacks':[
            if(packConflict){'productId':'pack1','baseVariantId':null,'sku':'BOOK-T',
              'unit':'Thùng','unitsPerCarton':10,'priceVnd':detailReads==1?50000:60000,
              'active':true,'available':true}
          ]}});
      }
      if(method=='PUT'){
        writes.add(Map.of(body!));
        if(writes.length==1){
          if(ambiguous){throw const AuthFailure('invalid_response');}
          throw AuthFailure(packConflict?'pack_changed':'product_changed',409);
        }
        return const AuthReply({'product':product});
      }
    }
    throw const AuthFailure('not_found',404);
  }
}

class CategoryIconConflictFixture implements AuthApi {
  CategoryIconConflictFixture({this.ambiguous=false});
  final bool ambiguous;
  static const oldIcon='12345678-1234-4123-8123-123456789abc.png';
  static const newIcon='12345678-1234-4123-8123-123456789abd.png';
  final writes=<Map<String,Object?>>[];
  int detailReads=0;
  Map<String,dynamic> get group=>{'id':'g','name':writes.isEmpty?'Tên cũ':'Tên mới',
    'code':'F01','line':writes.isEmpty?'NOTEBOOK':'STATIONERY',
    'sortOrder':0,'active':writes.isEmpty,'iconKey':writes.isEmpty?oldIcon:writes.length==1&&!ambiguous?newIcon:null};
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    // Simulate a category moved outside the first 300 browse entries.
    if(path=='/api/v1/admin/catalog/groups')return AuthReply({'groups':[if(writes.isEmpty)group]});
    if(path=='/api/v1/admin/catalog/products/search')return const AuthReply({'products':[],'nextOffset':null});
    if(path=='/api/v1/admin/catalog/groups/g'&&method=='GET'){
      detailReads++;
      return AuthReply({'group':group});
    }
    if(path=='/api/v1/admin/catalog/groups/g'&&method=='PUT'){
      writes.add(Map.of(body!));
      if(writes.length==1){
        if(ambiguous)throw const AuthFailure('invalid_response');
        throw const AuthFailure('category_icon_changed',409);
      }
      return AuthReply({'group':group});
    }
    throw const AuthFailure('not_found',404);
  }
}
