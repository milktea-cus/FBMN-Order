import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/admin_order_card.dart';
import 'package:tando/core/order_presentation.dart';
import 'package:tando/core/order_share.dart';

final order=<String,dynamic>{
  'id':'fixture','code':'DH-000001','createdAt':'2026-12-03T07:25:00Z',
  'status':'NEW','totalVnd':1250000,'recipient':'Người nhận','phone':'0900000000',
  'address':'Đường thử, Bạc Liêu','latitude':9.29,'longitude':105.72,
  'customer':{'name':'Chủ mới','storeName':'Quán mới','zalo':'0900000001'},
  'customerIdentity':{'name':'Chủ cũ','storeName':'Quán cũ'},
  'items':<Map<String,dynamic>>[],
};
void main(){
  test('export and Zalo text use separate SKU, quantity, unit and price snapshots',(){
    final text=orderShareText({...order,'items':[
      {'name':'Siro dâu','sku':'DAU','quantity':2,'unit':'Chai','unitPriceVnd':10000,'lineTotalVnd':20000},
      {'name':'Siro dâu','sku':'DAU-THUNG','quantity':3,'unit':'Thùng','unitsPerCarton':12,'unitPriceVnd':55000,'lineTotalVnd':165000},
    ],'totalVnd':185000});
    expect(text,contains('Siro dâu [DAU]'));
    expect(text,contains('2 Chai × 10.000đ = 20.000đ'));
    expect(text,contains('Siro dâu [DAU-THUNG]'));
    expect(text,contains('3 Thùng × 55.000đ = 165.000đ'));
    expect(text,contains('3 Thùng × 12 = 36 sản phẩm'));
    expect(orderConversion(3,'Thùng',null),isEmpty);
    expect(orderConversion(3,'Hộp',12),'3 Hộp × 12 = 36 sản phẩm');
    expect(text,contains('TỔNG CỘNG: 185.000đ'));
  });
  test('saved identity wins, including an intentionally missing store',(){
    expect(orderCustomerTitle(order),'Quán cũ');
    expect(orderOwnerName(order),'Chủ cũ');
    expect(orderCustomerTitle({...order,'customerIdentity':null}),'Quán mới');
    expect(orderCustomerTitle({...order,'customerIdentity':{'name':'Cá nhân','storeName':null}}),'Cá nhân');
    expect(orderCustomerTitle({'recipient':'Người nhận'}),'Người nhận');
  });
  test('Google Maps uses valid snapshot coordinates, then encoded address, never pickup placeholder',(){
    expect(orderMapUri(order)?.queryParameters['query'],'9.29,105.72');
    final fallback={...order,'latitude':91};
    expect(orderMapUri(fallback)?.queryParameters['query'],'Đường thử, Bạc Liêu');
    expect(orderMapUri({'address':'Nhận trực tiếp'}),isNull);
    expect(orderMapUri({'latitude':double.nan,'longitude':105,'address':' '}),isNull);
    final text=orderShareText(order,includeCustomerIdentity:true);
    expect(text,contains('Cửa hàng: Quán cũ'));
    expect(text,contains('Chủ cửa hàng: Chủ cũ'));
    expect(text,contains(orderMapUri(order).toString()));
    expect(text,isNot(contains('Quán mới')));
    final customerText=orderShareText(order);
    for(final value in ['Quán cũ','Chủ cũ','Quán mới','Chủ mới']){
      expect(customerText,isNot(contains(value)));
      expect(orderShareText(order,includeGps:false),isNot(contains(value)));
    }
    expect(customerText,contains('Người nhận: Người nhận'));
    expect(customerText,contains(orderMapUri(order).toString()));
    final addressOnly=orderShareText(order,includeGps:false);
    expect(addressOnly,contains('Google Maps (tìm theo địa chỉ):'));
    expect(addressOnly,contains(orderMapUri(order,includeGps:false).toString()));
    expect(addressOnly,isNot(contains(orderMapUri(order).toString())));
    expect(addressOnly,isNot(contains('9.29')));
    expect(addressOnly,isNot(contains('105.72')));
    expect(orderShareText({...order,'address':'Nhận trực tiếp'},includeGps:false),isNot(contains('Google Maps')));
    expect(orderShareText(fallback),contains('Google Maps (tìm theo địa chỉ):'));
    expect(orderShareText({...order,'latitude':null,'longitude':null,'address':'Nhận trực tiếp'}),isNot(contains('Google Maps')));
  });
  for(final admin in [true,false]){
    testWidgets('GPS preview and every export use the same role-filtered text for admin=$admin',(tester)async{
      final calls=<MethodCall>[],clipboard=<MethodCall>[];
      final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      const ui=MethodChannel('vn.tando/ui');
      messenger.setMockMethodCallHandler(ui,(call)async{calls.add(call);return null;});
      messenger.setMockMethodCallHandler(SystemChannels.platform,(call)async{clipboard.add(call);return null;});
      addTearDown((){
        messenger.setMockMethodCallHandler(ui,null);
        messenger.setMockMethodCallHandler(SystemChannels.platform,null);
      });
      final fixture={...order,'items':[{'name':'Sản phẩm thử','sku':'SP1','quantity':2,'unit':'Chai',
        'unitPriceVnd':625000,'lineTotalVnd':1250000}]};
      await tester.pumpWidget(MaterialApp(home:Scaffold(body:Builder(builder:(context)=>
        TextButton(onPressed:()=>showOrderShare(context,fixture,admin:admin),child:const Text('Share'))))));
      await tester.tap(find.text('Share'));await tester.pumpAndSettle();
      final gps=find.byType(CheckboxListTile);
      final map=find.byKey(const ValueKey('share-map-preview'));
      expect(tester.widget<CheckboxListTile>(gps).value,isTrue);
      expect(tester.widget<Text>(map).data,'Google Maps • Vị trí GPS');
      expect(find.text(orderMapUri(fixture).toString()),findsNothing);
      expect(find.text('Cửa hàng: Quán cũ'),admin?findsOneWidget:findsNothing);
      expect(find.text('Chủ cửa hàng: Chủ cũ'),admin?findsOneWidget:findsNothing);
      expect(tester.widget<Text>(find.byKey(const ValueKey('share-order-total'))).style!.fontWeight,FontWeight.w800);
      await tester.tap(gps);await tester.pumpAndSettle();
      expect(tester.widget<CheckboxListTile>(gps).value,isFalse);
      expect(tester.widget<Text>(map).data,'Google Maps • Theo địa chỉ');
      final expected=orderShareText(fixture,includeGps:false,includeCustomerIdentity:admin);
      await tester.ensureVisible(find.text('Sao chép'));await tester.pumpAndSettle();
      await tester.tap(find.text('Sao chép'));await tester.pumpAndSettle();
      expect(clipboard.where((x)=>x.method=='Clipboard.setData').last.arguments['text'],expected);
      for(final label in ['Ảnh PNG',if(admin)'File PDF']){
        await tester.ensureVisible(find.text(label));await tester.pumpAndSettle();
        await tester.tap(find.text(label));await tester.pumpAndSettle();
        final arguments=calls.where((c)=>c.method=='shareOrder').last.arguments as Map;
        expect(arguments['text'],expected);
        expect(arguments['format'],label=='Ảnh PNG'?'png':'pdf');
        final styles=arguments['styles'] as List;
        final total=styles.cast<Map>().singleWhere((s)=>s['role']=='total');
        expect(expected.substring(total['start'] as int,total['end'] as int),'TỔNG CỘNG: 1.250.000đ');
        expect(expected,contains(orderMapUri(fixture,includeGps:false).toString()));
        expect(expected,isNot(contains('9.29')));
        expect(expected,isNot(contains('105.72')));
      }
      expect(find.text('File PDF'),admin?findsOneWidget:findsNothing);
      await tester.ensureVisible(gps);await tester.pumpAndSettle();
      await tester.tap(gps);await tester.pumpAndSettle();
      expect(tester.widget<Text>(map).data,'Google Maps • Vị trí GPS');
      await tester.ensureVisible(find.text('Đóng'));await tester.pumpAndSettle();
      await tester.tap(find.text('Đóng'));await tester.pumpAndSettle();
      expect(tester.takeException(),isNull);
    });
  }
  for(final (width,scale) in [(320.0,1.0),(390.0,1.0),(320.0,1.8)]){
    testWidgets('share receipt controls remain reachable and balanced at $width / $scale',(tester)async{
      await tester.binding.setSurfaceSize(Size(width,720));
      addTearDown(()=>tester.binding.setSurfaceSize(null));
      final fixture={...order,
        'invoice':{'legalName':'Công ty thử','taxCode':'123','billingAddress':'Địa chỉ thử','invoiceEmail':'bill@example.invalid'},
        'items':[for(var i=0;i<20;i++){'name':'Sản phẩm tên dài số $i','sku':'SP-$i','quantity':2,
          'unit':'Chai','unitPriceVnd':1000,'lineTotalVnd':2000}]};
      await tester.pumpWidget(MaterialApp(builder:(context,child)=>MediaQuery(
        data:MediaQuery.of(context).copyWith(textScaler:TextScaler.linear(scale)),child:child!),
        home:Scaffold(body:Builder(builder:(context)=>
          TextButton(onPressed:()=>showOrderShare(context,fixture,admin:true),child:const Text('Share'))))));
      await tester.tap(find.text('Share'));await tester.pumpAndSettle();
      final copy=find.widgetWithText(OutlinedButton,'Sao chép');
      final png=find.widgetWithText(OutlinedButton,'Ảnh PNG');
      final pdf=find.widgetWithText(OutlinedButton,'File PDF');
      final zalo=find.widgetWithText(OutlinedButton,'Mở Zalo khách');
      expect(tester.getSize(copy).width,closeTo(tester.getSize(png).width,0.1));
      expect(tester.getSize(pdf).width,closeTo(tester.getSize(zalo).width,0.1));
      expect(tester.getCenter(copy).dy,closeTo(tester.getCenter(png).dy,0.1));
      expect(tester.getCenter(pdf).dy,closeTo(tester.getCenter(zalo).dy,0.1));
      expect(tester.getSize(copy).height,greaterThanOrEqualTo(48));
      final invoice=find.text('Thông tin xuất hóa đơn');
      await tester.ensureVisible(invoice);await tester.pumpAndSettle();
      expect(find.text('Công ty thử · MST: 123'),findsNothing);
      await tester.tap(invoice);await tester.pumpAndSettle();
      expect(find.text('Công ty thử · MST: 123'),findsOneWidget);
      await tester.ensureVisible(find.text('Đóng'));await tester.pumpAndSettle();
      await tester.tap(find.text('Đóng'));await tester.pumpAndSettle();
      expect(tester.takeException(),isNull);
    });
  }
  for(final (width,scale) in [(320.0,1.0),(360.0,1.0),(320.0,1.8)]){
    testWidgets('compact Admin card actions aligned at $width / $scale',(tester)async{
      await tester.binding.setSurfaceSize(Size(width,720));
      addTearDown(()=>tester.binding.setSurfaceSize(null));
      final taps=<String>[];
      await tester.pumpWidget(MaterialApp(builder:(context,child)=>MediaQuery(
        data:MediaQuery.of(context).copyWith(textScaler:TextScaler.linear(scale)),child:child!),
        home:Scaffold(body:Padding(padding:const EdgeInsets.all(12),child:AdminOrderCard(
          order:order,onOpen:()=>taps.add('open'),onZalo:()=>taps.add('zalo'),onExport:()=>taps.add('export'))))));
      await tester.pumpAndSettle();
      expect(find.text('Quán cũ'),findsOneWidget);
      expect(find.text('1.250.000đ'),findsOneWidget);
      expect(tester.widget<Text>(find.byKey(const ValueKey('admin-order-total'))).style!.fontWeight,FontWeight.w800);
      final zalo=find.byTooltip('Zalo khách'),share=find.byTooltip('Xuất đơn');
      expect(tester.getCenter(zalo).dy,closeTo(tester.getCenter(share).dy,0.1));
      expect(tester.getSize(zalo).width,greaterThanOrEqualTo(44));
      await tester.tap(zalo);await tester.pumpAndSettle();
      await tester.tap(share);await tester.pumpAndSettle();
      await tester.tap(find.text('Quán cũ'));await tester.pumpAndSettle();
      expect(taps,['zalo','export','open']);
      expect(tester.takeException(),isNull);
    });
  }
}
