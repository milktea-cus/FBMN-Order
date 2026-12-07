import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/admin_order_panel.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/ordering_panel.dart';

class OrderFixture implements AuthApi {
  final paths=<String>[];
  static const order={'id':'o','code':'TD-09','status':'COMPLETED',
    'totalVnd':2000,'createdAt':'2026-12-02T00:00:00Z','recipient':'Khách thử',
    'phone':'0900000000','address':'Địa chỉ mẫu','invoice':null,'notes':'',
    'items':[{'name':'Siro','sku':'SKU-1','quantity':2,'unit':'Chai','unitPriceVnd':1000,'lineTotalVnd':2000}]};
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    expect(token,'fixture.signed');
    paths.add(path);
    if(path=='/api/v1/me/orders/search'||path=='/api/v1/admin/orders/search'){
      return const AuthReply({'orders':[order],'nextOffset':null,'newCount':1});
    }
    if(path=='/api/v1/me/orders/o')return const AuthReply({'order':order});
    throw const AuthFailure('not_found',404);
  }
}
void main(){
  testWidgets('09A customer shares only own detail as text and PNG from list and detail',(tester)async{
    final api=OrderFixture();
    final calls=<MethodCall>[];
    final clipboard=<MethodCall>[];
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    const ui=MethodChannel('vn.tando/ui');
    messenger.setMockMethodCallHandler(ui,(call)async{calls.add(call);return null;});
    messenger.setMockMethodCallHandler(SystemChannels.platform,(call)async{clipboard.add(call);return null;});
    addTearDown((){
      messenger.setMockMethodCallHandler(ui,null);
      messenger.setMockMethodCallHandler(SystemChannels.platform,null);
    });
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:OrdersPanel(
      client:OrderingClient(api,'fixture.signed'),sessionError:(_)=>fail('session'),openCart:()=>fail('cart')))));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Chia sẻ đơn'));await tester.pumpAndSettle();
    expect(find.text('Chia sẻ đơn hàng'),findsOneWidget);
    expect(find.byType(LinearProgressIndicator),findsNothing);
    expect(find.text('File PDF'),findsNothing);
    expect(find.text('Mở Zalo khách'),findsNothing);
    await tester.ensureVisible(find.text('Sao chép'));
    await tester.tap(find.text('Sao chép'));await tester.pumpAndSettle();
    expect(clipboard.where((x)=>x.method=='Clipboard.setData').single.arguments['text'],contains('TD-09'));
    await tester.ensureVisible(find.text('Ảnh PNG'));
    await tester.tap(find.text('Ảnh PNG'));await tester.pumpAndSettle();
    final share=calls.where((x)=>x.method=='shareOrder').single;
    expect(share.arguments['format'],'png');
    expect(share.arguments['text'],contains('TỔNG CỘNG: 2.000đ'));
    await tester.tap(find.text('Đóng'));await tester.pumpAndSettle();
    await tester.tap(find.text('TD-09'));await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Chia sẻ đơn').last);await tester.pumpAndSettle();
    expect(find.text('Ảnh PNG'),findsOneWidget);expect(find.text('File PDF'),findsNothing);
    expect(api.paths.where((x)=>x=='/api/v1/me/orders/o').length,2);
    expect(api.paths.any((x)=>x.startsWith('/api/v1/admin/')),isFalse);
  });
  for(final (width,scale) in [(320.0,1.0),(360.0,1.0),(320.0,1.8)]){
    testWidgets('09A admin controls compact at $width / $scale',(tester)async{
      await tester.binding.setSurfaceSize(Size(width,720));
      addTearDown(()=>tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(MaterialApp(builder:(context,child)=>MediaQuery(
        data:MediaQuery.of(context).copyWith(textScaler:TextScaler.linear(scale)),child:child!),
        home:Scaffold(body:AdminOrdersPanel(client:AdminOrderClient(OrderFixture(),'fixture.signed'),
          sessionError:(_)=>fail('session')))));
      await tester.pumpAndSettle();
      final query=find.byKey(const ValueKey('orders-query'));
      final status=find.byType(DropdownButtonFormField<String>);
      final newOrder=find.byKey(const ValueKey('orders-new'));
      final create=find.byKey(const ValueKey('orders-create'));
      expect(query,findsOneWidget);expect(status,findsOneWidget);
      expect(newOrder,findsOneWidget);expect(create,findsOneWidget);
      if(scale==1){
        expect(tester.getTopLeft(query).dy,closeTo(tester.getTopLeft(status).dy,1));
        expect(tester.getCenter(newOrder).dy,closeTo(tester.getCenter(create).dy,1));
        expect(tester.getRect(newOrder).right,lessThan(tester.getRect(create).left));
      }
      expect(tester.getTopLeft(newOrder).dy,greaterThan(tester.getBottomLeft(query).dy));
      expect(tester.takeException(),isNull);
    });
  }
}
