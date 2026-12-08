import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/admin_order_panel.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/crm_panel.dart';

class CrmFixture implements AuthApi {
  final calls=<String>[];
  final extraCustomers=<Map<String,dynamic>>[];
  Map<String,Object?>? reportBody;
  final customer=<String,dynamic>{
    'id':'buyer','code':'KH-QA','name':'Khách mẫu','storeName':'','phone':'000','email':'qa@example.invalid',
    'lastPurchaseAt':null,'monthVnd':'10000','lifetimeVnd':'20000','completedOrders':2,
    'active':true,'addresses':<Map<String,dynamic>>[],'invoice':null,
    'canViewPrice':false,'priceAccessRevision':0,
  };
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    expect(token,'fixture.signed');
    calls.add(path);
    if(path.endsWith('/customers/search'))return AuthReply({'customers':[customer,...extraCustomers],'nextOffset':null});
    if(path.endsWith('/customers/buyer'))return AuthReply({'customer':Map<String,dynamic>.of(customer)});
    if(path.endsWith('/customers/buyer/price-access')){
      expect(method,'POST');
      expect(body?['revision'],customer['priceAccessRevision']);
      customer['canViewPrice']=body?['approved'];
      customer['priceAccessRevision']=(customer['priceAccessRevision'] as int)+1;
      return AuthReply({'customer':Map<String,dynamic>.of(customer)});
    }
    if(path.endsWith('/customers/buyer/orders'))return const AuthReply({'orders':[],'nextOffset':null});
    if(path.endsWith('/customers/buyer/skus'))return const AuthReply({'skus':[],'nextOffset':null});
    if(path.endsWith('/catalog/products/search'))return const AuthReply({'products':[{'id':'p1','name':'Sản phẩm thử','sku':'P1','active':true}],'nextOffset':null});
    if(path.endsWith('/reports/sales')){
      reportBody=body;
      return const AuthReply({'totalVnd':'10000','lineTotalVnd':'9999','groupedTotalVnd':'9999',
        'reconciled':false,'completedOrders':1,'rows':[{'id':'2026-12-02','label':'2026-12-02','orders':1,'totalVnd':'10000'}],'nextOffset':null,
        'from':'2026-12-01T17:00:00.000Z','to':'2026-12-02T17:00:00.000Z'});
    }
    throw const AuthFailure('not_found',404);
  }
}
void main(){
  test('admin account carries explicit role without changing wire channel',(){
    final account=AuthAccount.fromReply(const AuthReply({'user':{'id':'s','email':'s@example.invalid','role':'ADMIN','adminRole':'STAFF'}}));
    expect(account.role,'ADMIN');expect(account.isStaff,isTrue);
    expect(()=>AuthAccount.fromReply(const AuthReply({'user':{'id':'s','email':'s@example.invalid','role':'CUSTOMER','adminRole':'OWNER'}})),throwsA(isA<AuthFailure>()));
  });
  testWidgets('staff CRM has no owner-only create or assignment controls',(tester)async{
    final api=CrmFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminCrmPanel(
      client:AdminOrderClient(api,'fixture.signed',staff:true),sessionError:(_)=>fail('session'),openOrder:(_)=>fail('order')))));
    await tester.pumpAndSettle();
    expect(find.text('Thêm khách hàng'),findsNothing);
    expect(find.text('Nhân viên: Tất cả'),findsNothing);
    expect(find.text('Khách mẫu'),findsOneWidget);
    await tester.tap(find.text('Khách mẫu'));await tester.pumpAndSettle();
    final finder=find.byType(SwitchListTile);
    await tester.scrollUntilVisible(finder,100,scrollable:find.byType(Scrollable).last);
    expect(tester.widget<SwitchListTile>(finder).onChanged,isNull);
  });
  test('report money formatting preserves large VND integers exactly',(){
    expect(crmMoney('9007199254740993'),'9.007.199.254.740.993đ');
    expect(crmMoney('0'),'0đ');
    expect(crmMoney(null),'—');
    expect(crmDate(DateTime(2026,12,2)),'2026-12-02');
  });
  testWidgets('CRM opens profile and SKU history', (tester)async{
    final api=CrmFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminCrmPanel(
      client:AdminOrderClient(api,'fixture.signed'),sessionError:(_)=>fail('session'),openOrder:(_)=>fail('order')))));
    await tester.pumpAndSettle();
    expect(find.text('Khách mẫu'),findsOneWidget);
    await tester.tap(find.text('Khách mẫu'));await tester.pumpAndSettle();
    expect(find.text('Email: qa@example.invalid'),findsOneWidget);
    await tester.tap(find.text('SKU đã mua'));await tester.pumpAndSettle();
    expect(api.calls,contains('/api/v1/admin/customers/buyer/skus'));
  });
  testWidgets('CRM approval switch changes yellow dot to green after confirmed write',(tester)async{
    final api=CrmFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminCrmPanel(
      client:AdminOrderClient(api,'fixture.signed'),sessionError:(_)=>fail('session'),openOrder:(_)=>fail('order')))));
    await tester.pumpAndSettle();
    final dot=find.byKey(const ValueKey('price-status:buyer'));
    expect(tester.widget<Icon>(dot).color,Colors.amber);
    await tester.tap(find.text('Khách mẫu'));await tester.pumpAndSettle();
    final toggle=find.widgetWithText(SwitchListTile,'Cho phép xem giá');
    await tester.scrollUntilVisible(toggle,160,scrollable:find.byType(Scrollable).first);
    expect(tester.widget<SwitchListTile>(toggle).value,isFalse);
    await tester.tap(toggle);await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(toggle).value,isTrue);
    await tester.pageBack();await tester.pumpAndSettle();
    expect(tester.widget<Icon>(dot).color,Colors.green);
  });
  testWidgets('customer list cards stay compact with long data and different contacts', (tester) async {
    await tester.binding.setSurfaceSize(const Size(360,900));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    final api=CrmFixture();
    final longCode='KH-${List.filled(100,'X').join()}';
    api.customer['code']=longCode;
    api.extraCustomers.add({...api.customer,'id':'other','code':'KH-OTHER',
      'name':List.filled(15,'Tên khách rất dài').join(' '),'phone':'0900000001',
      'zalo':'0900000002','accountState':'PENDING',
      'monthVnd':'9007199254740993','addresses':[{'address':'Địa chỉ mẫu'}]});
    for(final scale in [1.0,1.8]){
      await tester.pumpWidget(MaterialApp(
        builder:(context,child)=>MediaQuery(data:MediaQuery.of(context).copyWith(
          textScaler:TextScaler.linear(scale)),child:child!),
        home:Scaffold(body:AdminCrmPanel(client:AdminOrderClient(api,'fixture.signed'),
          sessionError:(_)=>fail('session'),openOrder:(_)=>fail('order')))));
      await tester.pumpAndSettle();
      final first=find.byKey(const ValueKey('customer-card:buyer'));
      final other=find.byKey(const ValueKey('customer-card:other'));
      expect(first,findsOneWidget);
      expect(other,findsOneWidget);
      expect(tester.getSize(first).height,tester.getSize(other).height);
      expect(tester.getSize(first).height,lessThan(180));
      expect(find.textContaining(longCode),findsNothing);
      expect(find.text('Tháng: 10.000đ'),findsOneWidget);
      expect(find.descendant(of:other,matching:find.byTooltip('Gọi khách')),findsOneWidget);
      expect(find.descendant(of:other,matching:find.byTooltip('Zalo khách')),findsOneWidget);
      expect(find.descendant(of:other,matching:find.byTooltip('Chỉ đường')),findsOneWidget);
      expect(tester.takeException(),isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    }
  });
  testWidgets('sales filters are sent to server and reconciliation failure is visible',(tester)async{
    final api=CrmFixture();
    await tester.pumpWidget(MaterialApp(home:AdminSalesPage(
      client:AdminOrderClient(api,'fixture.signed'),sessionError:(_)=>fail('session'))));
    await tester.pumpAndSettle();
    expect(api.reportBody?['period'],'MONTH');
    expect(find.text('CẢNH BÁO: Số liệu chưa khớp'),findsOneWidget);
    final reportRow=find.byKey(const ValueKey('sales-row:2026-12-02'));
    expect(reportRow,findsOneWidget);
    expect(find.descendant(of:reportRow,matching:find.text('2026-12-02')),findsOneWidget);
    expect(find.descendant(of:reportRow,matching:find.text('10.000đ')),findsOneWidget);
    expect(find.byType(Card),findsOneWidget);
    expect(find.text('Trang sau'),findsNothing);
    await tester.tap(find.text('Tháng'));await tester.pumpAndSettle();
    await tester.tap(find.text('Ngày').last);await tester.pumpAndSettle();
    expect(api.reportBody?['period'],'DAY');
    expect(api.reportBody?['dimension'],'TIME');
    await tester.tap(find.text('Lọc sản phẩm / doanh thu'));await tester.pumpAndSettle();
    await tester.tap(find.text('Chọn sản phẩm (tất cả)'));await tester.pumpAndSettle();
    await tester.tap(find.text('Sản phẩm thử'));await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last,'P1');
    await tester.tap(find.text('Áp dụng'));await tester.pumpAndSettle();
    expect(api.reportBody?['productId'],'p1');expect(api.reportBody?['sku'],'P1');
  });
}
