import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/admin_order_panel.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/notification_panel.dart';
import 'package:tando/core/count_badge.dart';

class IntakeFixture implements AuthApi {
  int unread=1;
  final calls=<String>[];
  final order=<String,dynamic>{
    'id':'o','code':'DH-TEST','status':'NEW','revision':'2026-12-02T00:00:00.000Z',
    'createdAt':'2026-12-02T00:00:00.000Z','recipient':'Khách thử','phone':'000',
    'address':'Địa chỉ mẫu','totalVnd':10000,'invoice':null,'items':[
      {'id':'i','productId':'p','variantId':null,'sku':'SKU','name':'Mặt hàng mẫu',
        'unit':'Chai','quantity':1,'unitPriceVnd':10000,'lineTotalVnd':10000}
    ],
  };
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    calls.add('$method $path');
    if(path=='/api/v1/admin/orders/search')return AuthReply({'orders':[Map.of(order)],'newCount':1,'nextOffset':null});
    if(path=='/api/v1/admin/orders/o')return AuthReply({'order':Map.of(order)});
    if(path=='/api/v1/admin/orders/o/status'){
      expect(body?['revision'],order['revision']);
      expect(body?['operationId'],matches(RegExp(r'^[0-9a-f-]{36}$')));
      expect(body?['reason'],'Đã kiểm tra');
      order['status']=body?['status'];order['revision']='2026-12-02T00:01:00.000Z';
      return AuthReply({'order':Map.of(order)});
    }
    if(path=='/api/v1/me/notifications'||path=='/api/v1/me/notifications/search') {
      return AuthReply({
      'unread':unread,'nextOffset':null,'notifications':[{'id':'n','orderId':'o','title':'Đơn hàng mới',
        'body':'Có đơn hàng cần xử lý','createdAt':'2026-12-02T00:00:00.000Z','readAt':unread==0?'2026-12-02T00:00:01.000Z':null}],
      });
    }
    if(path=='/api/v1/me/notifications/read'||path=='/api/v1/me/notifications/read-all'){
      unread=0;return const AuthReply({'ok':true,'unread':0});
    }
    throw const AuthFailure('not_found',404);
  }
}
class PickerFixture extends IntakeFixture {
  bool groupActive=true;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    final summary=<String,dynamic>{
      'id':'p','groupId':'outside-list','groupName':'Nhóm ngoài danh sách','name':'Hàng chọn thử',
      'sku':'FIXTURE-P','unit':'Chai','active':true,'hasVariants':false,
      'priceVnd':12000,'minPriceVnd':12000,'maxPriceVnd':12000,
    };
    if(path.endsWith('/catalog/groups'))throw const AuthFailure('unavailable');
    if(path.endsWith('/catalog/search-index'))throw const AuthFailure('not_found',404);
    if(path.endsWith('/catalog/products/search')){
      expect(body?['sellableOnly'],true);
      return AuthReply({'products':[summary],'nextOffset':null});
    }
    if(path.endsWith('/catalog/products/p')){
      return AuthReply({'product':{...summary,'groupActive':groupActive,'variants':[]}});
    }
    return super.call(path,method:method,body:body,token:token);
  }
}
class ColdPickerFixture extends PickerFixture {
  final indexGate=Completer<void>();
  int indexReads=0;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(path.endsWith('/catalog/search-index')){
      indexReads++;
      await indexGate.future;
      return AuthReply({'products':[
        for(final (id,name,sku) in [('new','Hàng mới','LATEST'),('old','Hàng cũ','OLD')])
          {'id':id,'name':name,'sku':sku,'unit':'Chai','groupId':'g','groupName':'Siro',
            'active':true,'groupActive':true,'hasVariants':false,
            'priceVnd':12000,'sellableMinPriceVnd':12000,'sellableMaxPriceVnd':12000,
            'searchVariants':[]},
      ],'nextCursor':null});
    }
    return super.call(path,method:method,body:body,token:token);
  }
}
class DelayedInboxFixture extends IntakeFixture {
  DelayedInboxFixture({this.holdBell=false});
  final bool holdBell;
  final pending=Completer<AuthReply>(),bellPending=Completer<AuthReply>();
  int reads=0;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(path=='/api/v1/me/notifications'){
      reads++;
      if(reads==2)return pending.future;
      if(holdBell&&reads==3)return bellPending.future;
    }
    return super.call(path,method:method,body:body,token:token);
  }
}

class PagedInboxFixture extends IntakeFixture {
  Completer<AuthReply>? pendingPage;
  int pageReads=0;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(path=='/api/v1/me/notifications'){
      final reply=await super.call(path,method:method,body:body,token:token);
      return AuthReply({...reply.data,'nextOffset':20});
    }
    if(path=='/api/v1/me/notifications/search'){
      pageReads++;
      expect(body?['offset'],20);
      final pending=pendingPage;
      if(pending!=null)return pending.future;
      return AuthReply({'notifications':[],'unread':unread,'nextOffset':null});
    }
    return super.call(path,method:method,body:body,token:token);
  }
}

class NativeNoticeFixture extends TandoAuthApi {
  final fixture=IntakeFixture();
  int inboxFailures=0;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(path=='/api/v1/me/notifications'&&inboxFailures>0){
      inboxFailures--;
      fixture.calls.add('$method $path');
      throw const AuthFailure('unavailable',503);
    }
    return fixture.call(path,method:method,body:body,token:token);
  }
}
class NoticeStore implements SessionStore {
  @override
  Future<String?> read()async=>'fixture.signed';
  @override
  Future<void> write(String value)async{}
  @override
  Future<void> clear()async{}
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
  test('only valid forward transitions; terminal orders cannot change',(){
    expect(nextOrderStatuses('NEW'),['CONFIRMED','CANCELLED']);
    expect(nextOrderStatuses('CONFIRMED'),['DELIVERING','CANCELLED']);
    expect(nextOrderStatuses('DELIVERING'),['COMPLETED','CANCELLED']);
    expect(nextOrderStatuses('COMPLETED'),isEmpty);
    expect(nextOrderStatuses('CANCELLED'),isEmpty);
  });
  testWidgets('admin picker can select a sellable product when group list fails', (tester)async{
    final api=PickerFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminOrdersPanel(
      client:AdminOrderClient(api,'fixture.signed'),sessionError:(_)=>fail('unexpected session error')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tạo đơn'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Thêm mặt hàng'));
    await tester.pumpAndSettle();
    expect(find.text('Tải lại danh mục'),findsOneWidget);
    expect(find.text('Hàng chọn thử'),findsOneWidget);
    api.groupActive=false;
    await tester.tap(find.text('Hàng chọn thử'));
    await tester.pumpAndSettle();
    expect(find.text(const AuthFailure('product_unavailable').message),findsOneWidget);
    api.groupActive=true;
    await tester.tap(find.text('Hàng chọn thử'));
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of:find.byType(ListTile),matching:find.text('Hàng chọn thử')));
    await tester.pumpAndSettle();
    expect(find.textContaining('FIXTURE-P'),findsOneWidget);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('admin clears cold search without waiting and only shows latest query', (tester)async{
    final api=ColdPickerFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminOrdersPanel(
      client:AdminOrderClient(api,'fixture.signed'),sessionError:(_)=>fail('unexpected session error')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tạo đơn'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Thêm mặt hàng'));
    await tester.pumpAndSettle();
    final input=find.descendant(of:find.byType(AlertDialog),matching:find.byType(TextField));
    await tester.enterText(input,'OLD');
    await tester.pump(const Duration(milliseconds:250));
    await tester.pump();
    expect(api.indexReads,1);
    await tester.tap(find.byTooltip('Xóa tìm kiếm'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:250));
    await tester.pump();
    expect(find.descendant(of:find.byType(AlertDialog),matching:find.byType(LinearProgressIndicator)),findsNothing);
    expect(find.text('Hàng chọn thử'),findsOneWidget);
    expect(api.indexGate.isCompleted,isFalse);
    await tester.enterText(input,'LATEST');
    await tester.pump(const Duration(milliseconds:250));
    await tester.pump();
    expect(api.indexReads,1);
    api.indexGate.complete();
    await tester.pumpAndSettle();
    expect(find.text('Hàng mới'),findsOneWidget);
    expect(find.text('Hàng cũ'),findsNothing);
    expect(api.indexReads,1);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('admin confirms a new order from its detail', (tester)async{
    final api=IntakeFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminOrdersPanel(client:AdminOrderClient(api,'fixture.signed'),
      sessionError:(_)=>fail('unexpected session error')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Khách thử'));
    await tester.pumpAndSettle();
    expect(find.text('Mặt hàng mẫu'),findsOneWidget);
    final confirm=find.widgetWithText(FilledButton,'Xác nhận đơn');
    await tester.ensureVisible(confirm);
    await tester.tap(confirm);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last,'Đã kiểm tra');
    await tester.pumpAndSettle();
    final submit=find.widgetWithText(FilledButton,'Xác nhận');
    expect(tester.widget<FilledButton>(submit).onPressed,isNotNull);
    await tester.ensureVisible(submit);
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(api.order['status'],'CONFIRMED');
    expect(find.widgetWithText(FilledButton,'Bắt đầu giao'),findsOneWidget);
  });
  testWidgets('bell marks only selected notice read and opens its order', (tester)async{
    final api=IntakeFixture();
    String? opened;
    await tester.pumpWidget(MaterialApp(home:Scaffold(appBar:AppBar(actions:[
      NotificationBell(api:api,account:const AuthAccount(id:'u',email:'qa@example.invalid',role:'ADMIN'),
        token:'fixture.signed',sessionError:(_)=>fail('unexpected session error'),openOrder:(id)=>opened=id),
    ]))));
    await tester.pumpAndSettle();
    final badge=find.byKey(const ValueKey('notification-count-badge'));
    expect(tester.widget<RedCountBadge>(badge).count,1);
    await tester.tap(find.byTooltip('Thông báo'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Đơn hàng mới'));
    await tester.pumpAndSettle();
    expect(opened,'o');
    expect(api.unread,0);
    expect(tester.widget<RedCountBadge>(badge).count,0);
  });

  testWidgets('late inbox count cannot overwrite newer bell refresh', (tester)async{
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final api=DelayedInboxFixture();
    final badge=find.byKey(const ValueKey('notification-count-badge'));
    int count()=>tester.widget<RedCountBadge>(badge).count;
    await tester.pumpWidget(MaterialApp(home:Scaffold(appBar:AppBar(actions:[
      NotificationBell(api:api,account:const AuthAccount(id:'u',email:'qa@example.invalid',role:'ADMIN'),
        token:'fixture.signed',sessionError:(_)=>fail('session'),openOrder:(_){}),
    ]))));
    await tester.pumpAndSettle();
    expect(count(),1);
    await tester.tap(find.byTooltip('Thông báo'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:300));
    expect(api.reads,2);
    api.unread=2;
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
    await tester.pump(const Duration(milliseconds:700));
    expect(count(),2);
    api.pending.complete(const AuthReply({'notifications':[],'unread':1,'nextOffset':null}));
    await tester.pumpAndSettle();
    expect(count(),2);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for(final failBell in [false,true]){
    testWidgets('newest successful unread request wins even if a newer request fails: $failBell', (tester)async{
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final api=DelayedInboxFixture(holdBell:true);
    final badge=find.byKey(const ValueKey('notification-count-badge'));
    int count()=>tester.widget<RedCountBadge>(badge).count;
    await tester.pumpWidget(MaterialApp(home:Scaffold(appBar:AppBar(actions:[
      NotificationBell(api:api,account:const AuthAccount(id:'u',email:'qa@example.invalid',role:'ADMIN'),
        token:'fixture.signed',sessionError:(_)=>fail('session'),openOrder:(_){}),
    ]))));
    await tester.pumpAndSettle();
    expect(count(),1);
    await tester.tap(find.byTooltip('Thông báo'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:300));
    expect(api.reads,2);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
    expect(api.reads,3);
    // Keep a valid count while the newer request is still in flight.
    api.pending.complete(const AuthReply({'notifications':[],'unread':4,'nextOffset':null}));
    await tester.pumpAndSettle();
    expect(count(),4);
    if(failBell){
      api.bellPending.completeError(const AuthFailure('unavailable',503));
    }else{
      api.bellPending.complete(const AuthReply({'notifications':[],'unread':2,'nextOffset':null}));
    }
    await tester.pumpAndSettle();
    expect(count(),failBell?4:2);
    await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  testWidgets('first page updates unread even when retained pagination fails', (tester)async{
    final api=PagedInboxFixture();
    final badge=find.byKey(const ValueKey('notification-count-badge'));
    int count()=>tester.widget<RedCountBadge>(badge).count;
    await tester.pumpWidget(MaterialApp(home:Scaffold(appBar:AppBar(actions:[
      NotificationBell(api:api,account:const AuthAccount(id:'u',email:'qa@example.invalid',role:'ADMIN'),
        token:'fixture.signed',sessionError:(_)=>fail('session'),openOrder:(_){}),
    ]))));
    await tester.pumpAndSettle();
    expect(count(),1);
    await tester.tap(find.byTooltip('Thông báo'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Xem thêm'));
    await tester.pumpAndSettle();
    expect(api.pageReads,1);
    api.unread=5;
    api.pendingPage=Completer<AuthReply>();
    await tester.tap(find.text('Tải lại'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:700));
    expect(api.pageReads,2);
    expect(count(),5);
    api.pendingPage!.completeError(const AuthFailure('unavailable',503));
    await tester.pumpAndSettle();
    expect(count(),5);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('native push marker refreshes unread once and read-all clears the badge', (tester)async{
    const push=MethodChannel('vn.tando/push');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    String? marker;
    messenger.setMockMethodCallHandler(push,(call)async=>call.method=='marker'?marker:null);
    addTearDown(()=>messenger.setMockMethodCallHandler(push,null));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final api=NativeNoticeFixture();
    final session=SessionManager(api,NoticeStore(),'fixture.signed',
      onInvalid:(_)=>fail('unexpected session error'),onStorageFailure:()=>fail('storage'));
    final badge=find.byKey(const ValueKey('notification-count-badge'));
    int count()=>tester.widget<RedCountBadge>(badge).count;
    int reads()=>api.fixture.calls.where((c)=>c=='GET /api/v1/me/notifications').length;
    await tester.pumpWidget(MaterialApp(home:Scaffold(appBar:AppBar(actions:[
      NotificationBell(api:session,account:const AuthAccount(id:'u',email:'qa@example.invalid',role:'ADMIN'),
        token:session.handle,sessionError:(_)=>fail('session'),openOrder:(_){}),
    ]))));
    await tester.pumpAndSettle();
    expect(count(),1);expect(reads(),1);
    api.fixture.unread=2;marker='new-notice';
    Future<void> signal()async{
      await messenger.handlePlatformMessage('vn.tando/push',
        const StandardMethodCodec().encodeMethodCall(const MethodCall('changed')),(_){});
      await tester.pumpAndSettle();
    }
    await signal();
    expect(count(),2);expect(reads(),2);
    await signal();
    expect(reads(),2);
    // A transient error following the self-invalidation gets one retry.
    marker='retry-notice';api.fixture.unread=3;api.inboxFailures=1;
    await signal();
    expect(count(),3);expect(reads(),4);
    // A persistent error must not spin on the native marker.
    marker='offline-notice';api.fixture.unread=4;api.inboxFailures=2;
    await signal();
    expect(count(),3);expect(reads(),6);
    await signal();
    expect(count(),4);expect(reads(),7);
    await tester.tap(find.byTooltip('Thông báo'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Đọc tất cả'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();
    expect(count(),0);
    expect(api.fixture.unread,0);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
    await session.close();
    api.close();
  });
}
