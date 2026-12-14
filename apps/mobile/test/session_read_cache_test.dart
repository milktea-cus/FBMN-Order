import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/admin_order_panel.dart';
import 'package:tando/core/crm_panel.dart';
import 'package:tando/core/retained_tabs.dart';
import 'package:tando/core/ordering_panel.dart';
import 'package:tando/core/offline_draft_panel.dart';

class _Store implements SessionStore {
  String? token = 'fixture.signed';
  @override
  Future<String?> read() async => token;
  @override
  Future<void> write(String value) async {token=value;}
  @override
  Future<void> clear() async {token=null;}
}

class _Transport implements AuthApi {
  final calls=<String>[];
  Future<AuthReply> Function(String, String, Map<String,Object?>?) respond =
      (path, method, body) async => AuthReply({'value':path,'body':body});
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token}) {
    calls.add('$method $path');
    return respond(path,method,body);
  }
}

SessionManager _session(_Transport api,{Duration Function()? now}) =>
    SessionManager(api,_Store(),'fixture.signed',cacheClock:now,
      onInvalid:(_)=>fail('unexpected auth failure'),onStorageFailure:()=>fail('storage'));

class _DraftSession extends SessionManager {
  _DraftSession(_Transport api,this._offline):super(api,_Store(),'fixture.signed',
    priceAccess:(true,1),onInvalid:(_)=>fail('unexpected auth failure'),onStorageFailure:()=>fail('storage'));
  final CustomerOffline _offline;
  @override
  CustomerOffline get offline => _offline;
}

class _RetainedProbe extends StatefulWidget {
  const _RetainedProbe({required this.session, required this.path});
  final SessionManager session;
  final String path;
  @override
  State<_RetainedProbe> createState() => _RetainedProbeState();
}

class _RetainedProbeState extends State<_RetainedProbe> with RetainedReads<_RetainedProbe> {
  bool _busy = false;
  @override
  AuthApi get retainedApi => widget.session;
  @override
  Set<ReadDomain> get retainedDomains => const {ReadDomain.profile};
  @override
  Duration get retainedTtl => const Duration(minutes: 5);
  @override
  bool get retainedBusy => _busy;
  @override
  void initState() {
    super.initState();
    unawaited(reloadRetained());
  }
  @override
  Future<void> reloadRetained() async {
    _busy = true;
    retainedReadStarted();
    try {
      await widget.session.call(widget.path, token: widget.session.handle);
      if (!mounted) return;
      retainedReadCheck();
      retainedReadSucceeded();
    } finally {
      _busy = false;
      if (mounted) retainedFinished();
    }
  }
  @override
  Widget build(BuildContext context) => Text(widget.path);
}

void main(){
  testWidgets('permission remount preserves exact checkout retry without replaying while in flight',(tester)async{
    final api=_Transport();
    final session=SessionManager(api,_Store(),'fixture.signed',priceAccess:(true,1),
      onInvalid:(_)=>fail('unexpected auth failure'),onStorageFailure:()=>fail('storage'));
    const payload=<String,Object?>{'version':'original','addressId':'address','invoice':false,'notes':'exact note'};
    final first=Completer<Map<String,dynamic>>();
    var sends=0;
    final attempt=session.checkoutAttempt;
    final running=attempt.submit(payload,(exact){
      sends++;
      expect(exact,payload);
      return first.future;
    });
    final initialFailure=expectLater(running,throwsA(isA<AuthFailure>()));
    api.respond=(path,method,body)async{
      if(path=='/api/v1/me'){
        return const AuthReply({'user':{
          'id':'buyer','email':'buyer@example.invalid','role':'CUSTOMER','canViewPrice':false,'priceAccessRevision':2}});
      }
      if(path=='/api/v1/me/cart/checkout'){
        sends++;
        expect(body,payload);
        return const AuthReply({'order':{'id':'committed','code':'ORDER'}});
      }
      if(path=='/api/v1/me/cart')throw const AuthFailure('price_approval_required',403);
      throw const AuthFailure('not_found',404);
    };
    var opened=0;
    Future<void> mount()async{
      await tester.pumpWidget(MaterialApp(home:Scaffold(body:CartPanel(
        key:ValueKey(session.priceAccessViewEpoch),client:OrderingClient(session,session.handle),
        sessionError:(_)=>fail('session'),openAccount:()=>fail('account'),openOrders:()=>opened++))));
      await tester.pumpAndSettle();
    }
    await mount();
    final retry=find.widgetWithText(FilledButton,'Thử lại gửi đơn');
    expect(tester.widget<FilledButton>(retry).onPressed,isNull);
    await session.validate('/api/v1/me',const AuthAccount(id:'buyer',email:'buyer@example.invalid',role:'CUSTOMER'));
    await mount();
    expect(session.canViewPrice,isFalse);
    expect(attempt.pending,payload);
    expect(tester.widget<FilledButton>(retry).onPressed,isNull);
    expect(sends,1);
    first.completeError(const AuthFailure('unavailable',503));
    await initialFailure;
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(retry).onPressed,isNotNull);
    await tester.tap(retry);
    await tester.pumpAndSettle();
    expect(sends,2);
    expect(attempt.pending,isNull);
    expect(opened,1);
    await tester.pumpWidget(const SizedBox());
    await session.close();
  });
  test('price revisions invalidate cached products and fence stale priced responses',()async{
    final api=_Transport();
    final delayed=Completer<AuthReply>();
    final session=SessionManager(api,_Store(),'fixture.signed',priceAccess:(true,1),
      onInvalid:(_)=>fail('unexpected auth failure'),onStorageFailure:()=>fail('storage'));
    api.respond=(path,method,body)async{
      if(path.endsWith('/slow'))return delayed.future;
      return const AuthReply({'canViewPrice':false,'priceAccessRevision':2,'product':{'priceVnd':null}});
    };
    final stale=session.call('/api/v1/catalog/products/slow',token:'fixture.signed');
    final staleCheck=expectLater(stale,throwsA(isA<AuthFailure>()));
    await Future<void>.delayed(Duration.zero);
    final fresh=await session.call('/api/v1/catalog/products/fresh',token:'fixture.signed');
    expect(fresh.data['canViewPrice'],isFalse);
    expect(session.canViewPrice,isFalse);
    expect(session.priceAccessViewEpoch,1);
    delayed.complete(const AuthReply({'canViewPrice':true,'priceAccessRevision':1,'product':{'priceVnd':50000}}));
    await staleCheck;
    expect(session.canViewPrice,isFalse);
    await session.close();
  });
  test('repeated pending cart denials and home replies do not remount or invalidate',()async{
    final api=_Transport();
    var changes=0;
    final session=SessionManager(api,_Store(),'fixture.signed',priceAccess:(false,0),
      onInvalid:(_)=>fail('unexpected auth failure'),onStorageFailure:()=>fail('storage'),
      onPriceAccessChanged:()=>changes++);
    api.respond=(path,method,body)async{
      if(path.endsWith('/cart'))throw const AuthFailure('price_approval_required',403);
      return const AuthReply({'canViewPrice':false,'priceAccessRevision':0});
    };
    for(var i=0;i<5;i++){
      await expectLater(session.call('/api/v1/me/cart',token:session.handle),
        throwsA(isA<AuthFailure>().having((e)=>e.code,'code','price_approval_required')));
      await session.call('/api/v1/me/home',token:session.handle);
      expect(session.canViewPrice,isFalse);
      expect(session.priceAccessViewEpoch,0);
      expect(session.readRevision(ReadDomain.products),0);
    }
    expect(changes,0);
    await session.close();
  });

  test('explicit price denial fences even a higher-revision approval already in flight',()async{
    final api=_Transport();
    final session=SessionManager(api,_Store(),'fixture.signed',priceAccess:(true,1),
      onInvalid:(_)=>fail('unexpected auth failure'),onStorageFailure:()=>fail('storage'));
    final started=Completer<void>(), delayed=Completer<AuthReply>();
    api.respond=(path,method,body)async{
      if(path.endsWith('/slow')){
        started.complete();
        return delayed.future;
      }
      if(path.endsWith('/cart'))throw const AuthFailure('price_approval_required',403);
      return const AuthReply({'canViewPrice':true,'priceAccessRevision':4});
    };
    final stale=session.call('/api/v1/catalog/products/slow',token:session.handle);
    final rejected=expectLater(stale,throwsA(isA<AuthFailure>().having((e)=>e.code,'code','data_changed')));
    await started.future;
    await expectLater(session.call('/api/v1/me/cart',token:session.handle),throwsA(isA<AuthFailure>()));
    expect(session.canViewPrice,isFalse);
    delayed.complete(const AuthReply({'canViewPrice':true,'priceAccessRevision':2,'product':{'priceVnd':50000}}));
    await rejected;
    expect(session.canViewPrice,isFalse);
    await session.call('/api/v1/catalog/products/fresh',token:session.handle);
    expect(session.canViewPrice,isTrue);
    await session.close();
  });

  testWidgets('revoked draft PUT releases the claim and browser lock after route disposal',(tester)async{
    const items=[{'productId':'p1','variantId':null,'quantity':1,'name':'Fixture','variantName':''}];
    final calls=<String>[];
    final store=CustomerOffline('fixture.signed',operation:(op,scope,key,[value])async{
      calls.add(op);
      switch(op){
        case 'read':
          return {'state':'ok','value':{'savedAt':DateTime.now().millisecondsSinceEpoch,
            'data':{'version':'original','items':items,'claimed':false}}};
        case 'draftClaim':
          expect(value,{'version':'original'});
          return {'state':'ok','value':{'version':'claimed','items':items,'claimed':true}};
        case 'draftRelease':
          expect(value,{'version':'claimed'});
          return {'state':'ok','value':{'version':'released','items':items,'claimed':false}};
        case 'draftFinish':
          expect(value,{'version':'claimed'});
          return {'state':'ok'};
      }
      fail('Unexpected operation $op');
    });
    final api=_Transport();
    final session=_DraftSession(api,store);
    final reply=Completer<AuthReply>();
    api.respond=(path,method,body)=>reply.future;
    await tester.pumpWidget(MaterialApp(home:OfflineDraftPanel(manager:session,token:session.handle,
      sessionError:(_)=>fail('session'),readOnlineCart:()async=>{'version':'online'},apply:(cart,refs)async{
        await session.transferDraftCart(session.handle,{'version':cart['version'],'items':refs});
      })));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chuyển nháp vào giỏ online'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Xác nhận'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:350));
    expect(api.calls,contains('PUT /api/v1/me/cart'));
    expect(calls,['read','draftClaim']);
    await tester.pumpWidget(const SizedBox());
    reply.completeError(const AuthFailure('price_approval_required',403));
    await tester.pumpAndSettle();
    expect(session.canViewPrice,isFalse);
    expect(calls,['read','draftClaim','draftRelease','draftFinish']);
    await session.close();
  });

  test('reopening customer detail reads the current reference price',()async{
    final api=_Transport(),s=_session(api);
    var visible=false;
    api.respond=(path,method,body)async=>AuthReply({'product':{'unitPriceVnd':visible?9800:null}});
    const path='/api/v1/catalog/products/p1';
    expect((await s.call(path,token:s.handle)).data['product']['unitPriceVnd'],isNull);
    visible=true;
    expect((await s.call(path,token:s.handle)).data['product']['unitPriceVnd'],9800);
    expect(api.calls.length,2);
    await s.close();
  });

  test('expired filter keys are pruned once without invalidating fresh keys', () async {
    var clock = Duration.zero;
    final api = _Transport(), session = _session(api, now: () => clock);
    const path = '/api/v1/catalog/products/search';
    Future<AuthReply> read(String query) => session.call(path, method: 'POST',
      body: {'query': query}, token: session.handle);
    await read('old');
    final before = session.readExpiryRevision(ReadDomain.products);
    clock = const Duration(minutes: 4);
    await read('current');
    clock = const Duration(minutes: 5);
    final expired = session.readExpiryRevision(ReadDomain.products);
    expect(expired, before + 1);
    expect(session.readExpiryRevision(ReadDomain.products), expired);
    await read('current');
    expect(api.calls.length, 2);
    expect(session.readExpiryRevision(ReadDomain.products), expired);
    await read('old');
    expect(api.calls.length, 3);
    expect(session.readExpiryRevision(ReadDomain.products), expired);
    expect(session.readRevision(ReadDomain.products), 0);
    await session.close();
  });

  testWidgets('retained page notices expiry already pruned by another read', (tester) async {
    var clock = Duration.zero;
    final api = _Transport(), session = _session(api, now: () => clock);
    const profile = '/api/v1/me/profile', addresses = '/api/v1/me/addresses';
    final binding = tester.binding;
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await session.call(profile, token: session.handle);
    clock = const Duration(minutes: 4);
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: _RetainedProbe(
      session: session, path: profile))));
    await tester.pumpAndSettle();
    expect(api.calls, ['GET $profile']);
    clock = const Duration(minutes: 5);
    await session.call(addresses, token: session.handle);
    expect(api.calls, ['GET $profile', 'GET $addresses']);
    binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(api.calls, ['GET $profile', 'GET $addresses', 'GET $profile']);
    binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(api.calls, ['GET $profile', 'GET $addresses', 'GET $profile']);
    await tester.pumpWidget(const SizedBox.shrink());
    await session.close();
  });


  test('catalog saves invalidate report cache and notify retained reports', () async {
    final api = _Transport(), session = _session(api, now: () => Duration.zero);
    const path = '/api/v1/admin/reports/sales';
    var label = 'Original';
    var reads = 0;
    api.respond = (p, method, body) async {
      if (p == path) {
        reads++;
        return AuthReply({'label': label});
      }
      if (body?['mode'] != 'preview') label = body!['name'] as String;
      return const AuthReply({});
    };
    Future<AuthReply> report() => session.call(path, method: 'POST',
      body: {'dimension': 'GROUP', 'offset': 0}, token: session.handle);
    expect((await report()).data['label'], 'Original');
    expect((await report()).data['label'], 'Original');
    expect(reads, 1);
    for (final (path, name) in [
      ('/api/v1/admin/catalog/groups/g1', 'Renamed group'),
      ('/api/v1/admin/catalog/products/p1', 'Renamed product'),
    ]) {
      final changed = session.readChanges.first;
      final revision = session.readRevision(ReadDomain.reports);
      await session.call(path, method: 'PATCH', body: {'name': name}, token: session.handle);
      expect(await changed, contains(ReadDomain.reports));
      expect(session.readRevision(ReadDomain.reports), greaterThan(revision));
      expect((await report()).data['label'], name);
      expect((await report()).data['label'], name);
    }
    expect(reads, 3);
    await session.call('/api/v1/admin/catalog/prices/import', method: 'POST',
      body: {'mode': 'preview'}, token: session.handle);
    expect((await report()).data['label'], 'Renamed product');
    expect(reads, 3);
    await session.close();
  });

  testWidgets('report pull refresh bypasses RAM cache and retains page offset', (tester) async {
    await tester.binding.setSurfaceSize(const Size(800, 1200));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final api = _Transport(), session = _session(api, now: () => Duration.zero);
    final offsets = <int>[];
    api.respond = (path, method, body) async {
      expect(path, '/api/v1/admin/reports/sales');
      final offset = body!['offset'] as int;
      offsets.add(offset);
      return AuthReply({
        'totalVnd': '10000', 'lineTotalVnd': '10000', 'groupedTotalVnd': '10000',
        'reconciled': true, 'completedOrders': 1,
        'rows': [{'label': 'Page $offset', 'totalVnd': '10000'}],
        'nextOffset': offset == 0 ? 20 : null,
        'from': '2026-12-01T17:00:00.000Z', 'to': '2026-12-02T17:00:00.000Z',
      });
    };
    await tester.pumpWidget(MaterialApp(home: AdminSalesPage(
      client: AdminOrderClient(session, session.handle), sessionError: (_) => fail('session'))));
    await tester.pumpAndSettle();
    expect(offsets, [0]);
    await tester.tap(find.text('Trang sau'));
    await tester.pumpAndSettle();
    expect(offsets, [0, 20]);
    expect(find.text('Page 20'), findsOneWidget);
    // Wait explicitly for the paginated response to finish. Exercise the
    // same callback wired to the pull gesture and the refresh button.
    expect(find.byType(LinearProgressIndicator), findsNothing);
    final before = session.readRevision(ReadDomain.reports);
    final indicator = tester.widget<RefreshIndicator>(find.byType(RefreshIndicator));
    await indicator.onRefresh();
    await tester.pumpAndSettle();
    expect(session.readRevision(ReadDomain.reports), before + 1,
      reason: 'Manual report refresh must invalidate its RAM cache');
    expect(offsets, [0, 20, 20]);
    expect(find.text('Page 20'), findsOneWidget);
    expect(find.text('Page 0'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
    await session.close();
  });


  testWidgets('resume refreshes expired visible reads, not fresh or hidden pages', (tester) async {
    var clock = Duration.zero;
    final api = _Transport(), session = _session(api, now: () => clock);
    const profile = '/api/v1/me/profile', addresses = '/api/v1/me/addresses';
    final binding = tester.binding;
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    Widget shell(int selected) => MaterialApp(home: Scaffold(body: LazyPageStack(index: selected, pages: [
      _RetainedProbe(session: session, path: profile),
      _RetainedProbe(session: session, path: addresses),
    ])));
    Future<void> resumeAt(Duration at) async {
      binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      clock = at;
      binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
    }

    await tester.pumpWidget(shell(0));
    await tester.pumpAndSettle();
    await tester.pumpWidget(shell(1));
    await tester.pumpAndSettle();
    expect(api.calls, ['GET $profile', 'GET $addresses']);
    await resumeAt(const Duration(minutes: 4));
    expect(api.calls, ['GET $profile', 'GET $addresses']);
    await resumeAt(const Duration(minutes: 5));
    expect(api.calls, ['GET $profile', 'GET $addresses', 'GET $addresses']);
    await tester.pumpWidget(shell(0));
    await tester.pumpAndSettle();
    expect(api.calls, ['GET $profile', 'GET $addresses', 'GET $addresses', 'GET $profile']);
    await tester.pumpWidget(const SizedBox.shrink());
    await session.close();
  });


  test('catalog search-index is a scoped cached read and catalog writes invalidate it',()async{
    final api=_Transport(),s=_session(api);
    const path='/api/v1/admin/catalog/search-index';
    Future<AuthReply> index()=>s.call(path,method:'POST',body:{'cursor':null},token:s.handle);
    await index();
    await index();
    expect(api.calls.length,1);
    await s.call('/api/v1/admin/catalog/products/p1',method:'PUT',body:{'name':'fixture'},token:s.handle);
    await index();
    expect(api.calls.length,3);
  });

  test('RAM TTL, canonical filters, pages, app paths and defensive copies',()async{
    var clock=Duration.zero;
    final api=_Transport(),s=_session(api,now:()=>clock);
    const path='/api/v1/catalog/products/search';
    Future<AuthReply> read(Map<String,Object?> body)=>s.call(path,method:'POST',body:body,token:s.handle);
    final one=await read({'query':'A','offset':0});
    (one.data['body'] as Map)['query']='corrupt';
    final same=await read({'offset':0,'query':'A'});
    expect(same.data['body']['query'],'A');
    expect(api.calls.length,1);
    await read({'query':'A','offset':20});
    await read({'query':'B','offset':0});
    await s.call('/api/v1/admin/catalog/products/search',method:'POST',body:{'query':'A','offset':0},token:s.handle);
    expect(api.calls.length,4);
    clock=const Duration(minutes:4);
    await read({'offset':0,'query':'A'});
    expect(api.calls.length,4);
    clock=const Duration(minutes:5);
    await read({'offset':0,'query':'A'});
    expect(api.calls.length,5);
    refreshReads(s,{ReadDomain.products});
    await read({'offset':0,'query':'A'});
    expect(api.calls.length,6);
    final other=_session(api,now:()=>clock);
    await other.call(path,method:'POST',body:{'query':'A','offset':0},token:other.handle);
    expect(api.calls.length,7);
    await s.close();
    await expectLater(read({'query':'A','offset':0}),throwsA(isA<AuthFailure>()));
    await other.close();
  });

  test('coalescing, invalidation and late read cannot replace newer data',()async{
    final api=_Transport(),s=_session(api);
    final late=Completer<AuthReply>();
    var reads=0;
    api.respond=(path,method,body)async{
      if(method=='PUT')return const AuthReply({'cart':{'version':2}});
      if(++reads==1)return late.future;
      return const AuthReply({'cart':{'version':2}});
    };
    Future<AuthReply> read()=>s.call('/api/v1/me/cart',token:s.handle);
    final first=read(),duplicate=read();
    await Future<void>.delayed(Duration.zero);
    expect(reads,1);
    await s.call('/api/v1/me/cart',method:'PUT',body:{'version':1,'items':[]},token:s.handle);
    expect((await read()).data['cart']['version'],2);
    late.complete(const AuthReply({'cart':{'version':1}}));
    expect((await first).data['cart']['version'],2);
    expect((await duplicate).data['cart']['version'],2);
    expect((await read()).data['cart']['version'],2);
    expect(reads,2);
    await s.close();
  });

  test('cart badge observes confirmed cart and reorder replies, not checkout replay assumptions',()async{
    final api=_Transport(),s=_session(api);
    const path='/api/v1/me/cart';
    AuthReply count(int n)=>AuthReply({'cart':{'lines':[
      if(n>0){'quantity':n}
    ]}});
    api.respond=(path,method,body)async=>path.endsWith('/checkout')
      ? const AuthReply({'order':{'id':'o'}}) : count(method=='GET'?3:path.endsWith('/reorder')?8:5);
    expect(s.cartQuantity.value,isNull);
    await s.call(path,token:s.handle);
    expect(s.cartQuantity.value,3);
    await s.call(path,method:'PUT',body:{},token:s.handle);
    expect(s.cartQuantity.value,5);
    expect(s.cartQuantityCurrent,isTrue);
    await s.call('/api/v1/me/orders/o/reorder',method:'POST',body:{},token:s.handle);
    expect(s.cartQuantity.value,8);
    expect(s.cartQuantityCurrent,isTrue);
    await s.call('/api/v1/me/cart/checkout',method:'POST',body:{},token:s.handle);
    expect(s.cartQuantity.value,isNull);
    expect(s.cartQuantityCurrent,isFalse);
    await s.call(path,token:s.handle);
    expect(s.cartQuantity.value,3);
    expect(api.calls.where((v)=>v=='GET $path').length,2);
    await s.close();
    expect(s.cartQuantity.value,isNull);
  });

  test('overlapping cart writes leave the count for authoritative reconciliation',()async{
    final api=_Transport(),s=_session(api);
    const path='/api/v1/me/cart';
    final a=Completer<AuthReply>(),b=Completer<AuthReply>();
    AuthReply count(int n)=>AuthReply({'cart':{'lines':[{'quantity':n}]}});
    var writes=0;
    api.respond=(path,method,body)async=>method=='GET'?count(9):(++writes==1?a.future:b.future);
    await s.call(path,token:s.handle);
    final first=s.call(path,method:'PUT',body:{},token:s.handle);
    await Future<void>.delayed(Duration.zero);
    expect(s.cartQuantity.value,isNull);
    expect(s.cartQuantityCurrent,isFalse);
    final second=s.call(path,method:'PUT',body:{},token:s.handle);
    await Future<void>.delayed(Duration.zero);
    expect(writes,2);
    b.complete(count(6));
    await second;
    a.complete(count(2));
    await first;
    expect(s.cartQuantityCurrent,isFalse);
    expect(s.cartQuantity.value,isNull);
    await s.call(path,token:s.handle);
    expect(s.cartQuantityCurrent,isTrue);
    expect(s.cartQuantity.value,9);
    await s.close();
  });

  test('failed cart reconciliation hides uncertain quantity until confirmed again',()async{
    final api=_Transport(),s=_session(api);
    const path='/api/v1/me/cart';
    var offline=false;
    api.respond=(path,method,body)async{
      if(offline||method=='PUT')throw const AuthFailure('unavailable',503);
      return const AuthReply({'cart':{'lines':[{'quantity':3}]}});
    };
    await s.call(path,token:s.handle);
    expect(s.cartQuantity.value,3);
    await expectLater(s.call(path,method:'PUT',body:{},token:s.handle),throwsA(isA<AuthFailure>()));
    expect(s.cartQuantity.value,isNull);
    offline=true;
    await expectLater(s.call(path,token:s.handle),throwsA(isA<AuthFailure>()));
    expect(s.cartQuantity.value,isNull);
    offline=false;
    await s.call(path,token:s.handle);
    expect(s.cartQuantity.value,3);
    s.invalidateReads({ReadDomain.cart});
    expect(s.cartQuantity.value,isNull);
    await s.close();
  });

  test('session barrier applies even on hits; no bearer in cached replies',()async{
    final api=_Transport(),s=_session(api);
    api.respond=(path,method,body)async=>const AuthReply({'profile':{'name':'Fixture'}},token:'renewed.signed');
    final reply=await s.call('/api/v1/me/profile',token:s.handle);
    expect(reply.token,isNull);
    expect(s.currentToken,'renewed.signed');
    s.pause();
    var done=false;
    final pending=s.call('/api/v1/me/profile',token:s.handle).then((r){done=true;return r;});
    await Future<void>.delayed(Duration.zero);
    expect(done,isFalse);
    s.allow();
    expect((await pending).data['profile']['name'],'Fixture');
    expect(api.calls.length,1);
    await expectLater(s.call('/api/v1/me/profile',token:'another'),throwsA(isA<AuthFailure>()));
    await s.close();
  });

  test('errors and mutations are not cached; failed writes invalidate ambiguous state',()async{
    final api=_Transport(),s=_session(api);
    var failNext=true;
    api.respond=(path,method,body)async{
      if(method=='PATCH'||failNext){failNext=false;throw const AuthFailure('unavailable',503);}
      return const AuthReply({'profile':{'name':'Fixture'}});
    };
    Future<AuthReply> profile()=>s.call('/api/v1/me/profile',token:s.handle);
    await expectLater(profile(),throwsA(isA<AuthFailure>()));
    await profile();await profile();
    expect(api.calls.length,2);
    for(var i=0;i<2;i++){
      await expectLater(s.call('/api/v1/me/profile',method:'PATCH',body:{'name':'Fixture'},token:s.handle),throwsA(isA<AuthFailure>()));
    }
    await profile();
    expect(api.calls.length,5);
    await s.close();
  });
}
