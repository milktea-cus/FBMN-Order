import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/customer_actions.dart';
import 'package:tando/core/order_share.dart';
import 'package:tando/core/sales_filters.dart';

void main(){
  test('contact data is explicit, normalized, default address first',(){
    expect(contactNumber('+84 900 000 001'),'0900000001');
    expect(contactNumber('123'),isNull);
    expect(contactNumber('0900;000001'),isNull);
    final list=contactAddresses({'addresses':[
      {'id':'a','address':'','latitude':10.1,'longitude':105.2},
      {'id':'b','address':'Địa chỉ chính','isDefault':true},
      {'id':'c','address':''},
    ]});
    expect(list.map((x)=>x['id']),['b','a']);
    expect(hasGps(list[1]),isTrue);
    expect(hasGps({'latitude':91,'longitude':0}),isFalse);
  });
  testWidgets('missing contacts are hidden and directions use saved GPS',(tester)async{
    final calls=<MethodCall>[];
    const channel=MethodChannel('vn.tando/ui');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel,(call)async{calls.add(call);return null;});
    addTearDown(()=>TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel,null));
    await tester.pumpWidget(const MaterialApp(home:Scaffold(body:CustomerContactActions(customer:{}))));
    expect(find.byTooltip('Gọi khách'),findsNothing);
    expect(find.byTooltip('Zalo khách'),findsNothing);
    expect(find.byTooltip('Chỉ đường'),findsNothing);
    await tester.pumpWidget(const MaterialApp(home:Scaffold(body:CustomerContactActions(customer:{
      'phone':'0900000001','zalo':'0900000002','addresses':[{'address':'Địa chỉ','latitude':10.1,'longitude':105.2}],
    }))));
    await tester.tap(find.byTooltip('Gọi khách'));await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Zalo khách'));await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Chỉ đường'));await tester.pumpAndSettle();
    expect(calls.map((c)=>c.method),['contact','contact','directions']);
    expect(calls[0].arguments,{'phone':'0900000001','kind':'call'});
    expect(calls[1].arguments,{'phone':'0900000002','kind':'zalo'});
    expect(calls[2].arguments,{'address':'Địa chỉ','latitude':10.1,'longitude':105.2});
  });
  test('export keeps all 40 Unicode lines, totals and excludes internal fields',(){
    final order=<String,dynamic>{
      'code':'DH-test','createdAt':'2026-12-02T00:00:00Z','status':'NEW',
      'customer':{'name':'Khách thử','storeName':'Cửa hàng','email':'private@example.invalid'},
      'recipient':'Người nhận','phone':'0900000001','address':'Địa chỉ giao hàng','totalVnd':80000,
      'notes':'Giao chiều','audit':[{'reason':'SECRET INTERNAL'}],'token':'SECRET TOKEN',
      'items':[for(var i=1;i<=40;i++){'name':'Sản phẩm tiếng Việt $i','sku':'SKU-$i','unit':'Cái',
        'quantity':2,'unitPriceVnd':1000,'lineTotalVnd':2000}],
    };
    final text=orderShareText(order);
    for(var i=1;i<=40;i++){expect(text,contains('$i. Sản phẩm tiếng Việt $i [SKU-$i]'));}
    expect(text,contains('TỔNG CỘNG: 80.000đ'));
    expect(text,contains('2 Cái × 1.000đ = 2.000đ'));
    expect(text,isNot(contains('SECRET')));
    expect(text,isNot(contains('private@example.invalid')));
  });
  test('filter payload preserves snapshot SKU and stable sort',(){
    expect(const SalesFilters().data,isEmpty);
    expect(const SalesFilters(productId:'p1',productName:'SP',sku:'OLD-1',sort:'ASC').data,
      {'productId':'p1','sku':'OLD-1','sort':'ASC'});
  });
}
