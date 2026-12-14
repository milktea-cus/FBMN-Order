import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/auth_gate.dart';
import 'package:tando/core/npp_customer.dart';

Map<String,dynamic> config(String id,DateTime now)=> {
  'instanceId': 'npp-$id', 'code':'NPP-${id.toUpperCase()}','name':'NPP $id',
  'status':'active','protocolVersion':1,'apiVersion':1,
  'apiOrigin':'https://api-$id.example.com','authOrigin':'https://auth-$id.example.com',
  'authIssuer':'https://auth-$id.example.com/auth','imageOrigin':'https://images-$id.example.com',
  'revision':1,'expiresAt':now.add(const Duration(hours:1)).toIso8601String()
};
NppRoute fixture(String id,DateTime now)=>NppRoute.parse(config(id,now),'NPP-${id.toUpperCase()}',clock:now);
class Api implements AuthApi{
  Api(this.id);
  final String id;
  final calls=<String?>[];
  Completer<AuthReply>? pending;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    calls.add(token);
    return pending==null?AuthReply({'id':'same-id','instance':id}):await pending!.future;
  }
}
class GateApi implements AuthApi{
  int checks=0;
  @override Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(path=='/api/v1/me'){
      checks++;
      return const AuthReply({'user':{'id':'fixture','email':'customer@example.com','role':'CUSTOMER'}});
    }
    return const AuthReply({'ok':true});
  }
}
class Memory extends NppRouteMemory{
  String? selection,link;
  bool failClear=false,failRead=false,failRecovery=false;
  int recoveries=0;
  VoidCallback? onRecover;
  String? get code{
    final value=selection;
    if(value==null||value.startsWith('cleanup:'))return null;
    final raw=value.startsWith('binding:v2:')?value.substring('binding:v2:'.length):value;
    return raw.startsWith('[')?(jsonDecode(raw) as List).first as String:raw;
  }
  @override Future<String?> read()async{
    if(failRead)throw StateError('route key unavailable');
    return selection;
  }
  @override Future<void> recover()async{
    recoveries++;
    if(failRecovery)throw StateError('reset interrupted');
    onRecover?.call();
    selection=null;
    failRead=false;
  }
  @override Future<void> write(String value)async{
    if(value.startsWith('cleanup:')&&failClear)throw StateError('selection storage unavailable');
    selection=value;
  }
  @override Future<void> clear()async{
    if(failClear)throw StateError('selection storage unavailable');
    selection=null;
  }
  @override Future<String?> initialLink()async=>link;
  @override Future<String?> scan()async=>'NPP-B';
}
class Store implements SessionStore{
  String? token;
  int clears=0;
  bool failClear=false;
  VoidCallback? beforeClear;
  @override Future<String?> read()async=>token;
  @override Future<void> write(String value)async{token=value;}
  @override Future<void> clear()async{beforeClear?.call();if(failClear)throw StateError('secure cleanup unavailable');token=null;clears++;}
}
void main(){
  test('only a code or the exact trusted link is accepted',(){
    const origin='https://join.example.com';
    expect(nppCode('npp-a',linkOrigin:origin),'NPP-A');
    expect(nppCode('$origin/npp/NPP-B',linkOrigin:origin),'NPP-B');
    for(final value in ['https://evil.example.com/npp/NPP-A','$origin/npp/NPP-A?api=other',
      '$origin/npp/NPP-A#x','$origin/npp/%4EPP-A','http://join.example.com/npp/NPP-A',
      'https://join.example.com@evil.example.com/npp/NPP-A','A']){
      expect(nppCode(value,linkOrigin:origin),isNull);
    }
  });
  test('rejects pending, expired, mismatched, unsupported and untrusted origins',(){
    final now=DateTime.utc(2026,12,8);
    for(final overrides in <Map<String,dynamic>>[
      {'status':'pending'},{'expiresAt':now.toIso8601String()},{'apiVersion':99},
      {'code':'NPP-B'},{'apiOrigin':'http://api-a.example.com'},
      {'apiOrigin':'https://api-a.example.com/path'},{'authIssuer':'https://auth-b.example.com/auth'},
      {'apiOrigin':'https://127.0.0.1'},{'imageOrigin':'https://images-a.example.com?x=y'},
    ]){
      expect(()=>NppRoute.parse({...config('a',now),...overrides},'NPP-A',clock:now),
        throwsA(isA<AuthFailure>()));
    }
  });
  test('A/B same user and SKU identifiers never share credentials or late replies',()async{
    final now=DateTime.utc(2026,12,8);
    final a=fixture('a',now), b=fixture('b',now);
    expect(a.namespace,isNot(b.namespace));
    final ta=Api('a'),tb=Api('b');
    final apiA=NppBoundApi(a,ta,clock:()=>now),apiB=NppBoundApi(b,tb,clock:()=>now);
    ta.pending=Completer<AuthReply>();
    final request=apiA.call('/api/v1/me/cart',token:'token-a');
    final rejected=expectLater(request,throwsA(isA<AuthFailure>()));
    await Future<void>.delayed(Duration.zero);
    apiA.close();
    final reply=await apiB.call('/api/v1/me/cart',token:'token-b');
    expect(reply.data['instance'],'b');
    ta.pending!.complete(const AuthReply({'instance':'a'}));
    await rejected;
    expect(ta.calls,['token-a']);expect(tb.calls,['token-b']);
    await expectLater(apiA.call('/api/v1/me/cart',token:'token-a'),throwsA(isA<AuthFailure>()));
    await expectLater(apiB.call('/api/v1/me/devices/register',token:'token-b'),throwsA(isA<AuthFailure>()));
    expect(tb.calls,['token-b']);
  });
  test('expired route refreshes only the identical trusted target',()async{
    var now=DateTime.utc(2026,12,8);
    final a=fixture('a',now),transport=Api('a');
    final bound=NppBoundApi(a,transport,clock:()=>now,resolver:(_)=>Future.value(fixture('a',now)));
    now=now.add(const Duration(hours:2));
    expect((await bound.call('/api/v1/me/cart',token:'a')).data['instance'],'a');
    final replaced=NppBoundApi(a,transport,clock:()=>now,resolver:(_)=>Future.value(fixture('b',now)));
    await expectLater(replaced.call('/api/v1/me/cart',token:'a'),throwsA(isA<AuthFailure>()));
    expect(transport.calls,['a']);
  });
  test('confirmed binding continues with NPP authorization after invitation expiry',()async{
    var now=DateTime.utc(2026,12,8);
    final a=fixture('a',now),transport=Api('a');
    var lookups=0;
    final bound=NppBoundApi(a,transport,clock:()=>now,confirmedBinding:true,resolver:(_)async{
      lookups++;throw const AuthFailure('npp_route_unavailable',503);
    });
    now=now.add(const Duration(days:7));
    expect((await bound.call('/api/v1/me/cart',token:'a')).data['instance'],'a');
    expect(lookups,0);
    expect(transport.calls,['a']);
    bound.close();
  });
  testWidgets('sealed binding restores without resolver even with a new incoming invite',(tester)async{
    final previous=fixture('a',DateTime.utc(2026,1,1));
    final memory=Memory()..selection=previous.sealedSelection..link='NPP-B';
    final stores=<String,Store>{};
    var lookups=0;
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(_)async{lookups++;throw const AuthFailure('npp_route_unavailable',503);},
      storeFactory:(route)=>stores.putIfAbsent(route.id,Store.new),
      apiFactory:(route)=>Api(route.id)));
    await tester.pumpAndSettle();
    expect(stores.keys,['npp-a']);
    expect(memory.code,'NPP-A');
    expect(lookups,0);
    expect(find.text('Xác nhận'),findsNothing);
    expect(find.byTooltip('Đổi nơi đặt hàng'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('malformed sealed binding fails closed without transport or resolver',(tester)async{
    final invalid=jsonEncode(['NPP-A','npp-a','A',
      'https://evil.example.com','https://auth-a.example.com','https://wrong.example.com/auth',
      'https://images-a.example.com',null,1]);
    final memory=Memory()..selection='binding:v2:$invalid';
    var lookups=0,transports=0;
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(_)async{lookups++;return fixture('a',DateTime.now());},
      apiFactory:(route){transports++;return Api(route.id);}));
    await tester.pumpAndSettle();
    expect(lookups,0);expect(transports,0);
    expect(find.text('Thử lại'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('unreadable binding recovery requires consent and a successful wipe',(tester)async{
    final old=fixture('a',DateTime.now()),next=fixture('b',DateTime.now());
    final a=Store()..token='old.signed';
    final b=Store()..token='other.signed';
    final memory=Memory()..selection=old.sealedSelection..failRead=true..failRecovery=true;
    memory.onRecover=(){a.token=null;b.token=null;};
    var lookups=0,transports=0;
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(code)async{lookups++;expect(code,'NPP-B');return next;},
      storeFactory:(_)=>b,apiFactory:(_){transports++;return GateApi();}));
    await tester.pumpAndSettle();
    expect(lookups,0);expect(transports,0);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton,'Tiếp tục')).onPressed,isNull);
    await tester.tap(find.text('Khôi phục nơi đặt hàng'));await tester.pumpAndSettle();
    await tester.tap(find.text('Hủy'));await tester.pumpAndSettle();
    expect(memory.recoveries,0);expect(a.token,'old.signed');expect(b.token,'other.signed');
    await tester.tap(find.text('Khôi phục nơi đặt hàng'));await tester.pumpAndSettle();
    await tester.tap(find.text('Xóa phiên và khôi phục'));await tester.pumpAndSettle();
    expect(memory.recoveries,1);expect(lookups,0);expect(transports,0);
    expect(a.token,'old.signed');expect(memory.selection,old.sealedSelection);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton,'Tiếp tục')).onPressed,isNull);
    memory.failRecovery=false;
    await tester.tap(find.text('Khôi phục nơi đặt hàng'));await tester.pumpAndSettle();
    await tester.tap(find.text('Xóa phiên và khôi phục'));await tester.pumpAndSettle();
    expect(memory.recoveries,2);expect(memory.selection,isNull);
    expect(a.token,isNull);expect(b.token,isNull);
    expect(lookups,0);expect(transports,0);
    await tester.enterText(find.byType(TextField),'NPP-B');
    await tester.tap(find.text('Tiếp tục'));await tester.pumpAndSettle();
    expect(lookups,1);expect(transports,0);
    await tester.tap(find.text('Xác nhận'));await tester.pumpAndSettle();
    expect(memory.selection,next.sealedSelection);expect(transports,1);
    expect(find.widgetWithText(FilledButton,'Đăng nhập'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('legacy cold start requires a fresh route before secure migration',(tester)async{
    final memory=Memory()..selection=fixture('a',DateTime.now()).confirmedSelection;
    final stores=<String,Store>{};
    var offline=true;
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(code)async{
        if(offline){throw const AuthFailure('unavailable');}
        return fixture('a',DateTime.now());
      },
      storeFactory:(route)=>stores.putIfAbsent(route.id,Store.new),
      apiFactory:(route)=>Api(route.id)));
    await tester.pumpAndSettle();
    expect(memory.code,'NPP-A');
    expect(stores,isEmpty);
    offline=false;
    await tester.tap(find.text('Tiếp tục'));
    await tester.pumpAndSettle();
    expect(find.text('Xác nhận'),findsNothing);
    expect(stores.keys,['npp-a']);
    expect(stores['npp-a']!.clears,0);
    expect(memory.code,'NPP-A');
    expect(memory.selection,startsWith('binding:v2:'));
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('a new invitation cannot auto-confirm a different NPP',(tester)async{
    final memory=Memory()..selection=fixture('a',DateTime.now()).confirmedSelection..link='NPP-B';
    final stores=<String,Store>{};
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(code)async=>fixture('b',DateTime.now()),
      storeFactory:(route)=>stores.putIfAbsent(route.id,Store.new),
      apiFactory:(route)=>Api(route.id)));
    await tester.pumpAndSettle();
    expect(find.text('Xác nhận'),findsOneWidget);
    expect(memory.code,'NPP-A');
    expect(stores,isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('cold same-NPP invitation and its offline retry require confirmation',(tester)async{
    final memory=Memory()..selection=fixture('a',DateTime.now()).confirmedSelection..link='NPP-A';
    final stores=<String,Store>{};
    var offline=true;
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(_)async{
        if(offline)throw const AuthFailure('unavailable');
        return fixture('a',DateTime.now());
      },storeFactory:(route)=>stores.putIfAbsent(route.id,Store.new),apiFactory:(_)=>Api('a')));
    await tester.pumpAndSettle();
    offline=false;
    await tester.tap(find.text('Tiếp tục'));await tester.pumpAndSettle();
    expect(find.text('Xác nhận'),findsOneWidget);
    expect(stores,isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('failed preparation fences checkout and revalidates deferred resume without losing token',(tester)async{
    final api=GateApi(),store=Store()..token='fixture.signed';
    final prep=Completer<void>();
    SessionManager? session;
    var changed=false;
    await tester.pumpWidget(MaterialApp(home:AuthGate(admin:false,api:api,store:store,
      beforeChangeNpp:()=>prep.future,onChangeNpp:()=>changed=true,
      builder:(_,_,bound,_,_){
        session=bound as SessionManager;
        return Builder(builder:(context)=>Scaffold(body:FilledButton(
          onPressed:NppSwitchScope.of(context),child:const Text('Switch fixture'))));
      })));
    await tester.pumpAndSettle();
    expect(api.checks,1);
    await tester.tap(find.text('Switch fixture'));await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton,'Đổi nơi đặt hàng'));await tester.pump();
    final attempt=session!.checkoutAttempt;
    await expectLater(attempt.submit({'id':'fixture'},(_)async=>throw StateError('must not dispatch')),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_check')));
    expect(attempt.pending,isNull);
    for(final state in [AppLifecycleState.inactive,AppLifecycleState.hidden,AppLifecycleState.paused,
      AppLifecycleState.hidden,AppLifecycleState.inactive,AppLifecycleState.resumed]){
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    expect(api.checks,1);
    prep.completeError(StateError('selection persistence unavailable'));
    await tester.pumpAndSettle();
    expect(api.checks,2);
    expect(changed,false);
    expect(store.token,'fixture.signed');
    expect(store.clears,0);
    expect(find.text('Switch fixture'),findsOneWidget);
    expect(await attempt.submit({'id':'fixture'},(_)async=>{'ok':true}),{'ok':true});
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('legacy code or changed identity/branding requires confirmation',(tester)async{
    final now=DateTime.now();
    final previous=fixture('a',now).confirmedSelection;
    for(final entry in <(String,Map<String,dynamic>)>[
      ('NPP-A',config('a',now)),
      (previous,{...config('b',now),'code':'NPP-A'}),
      (previous,{...config('a',now),'name':'Renamed NPP'}),
      (previous,{...config('a',now),'apiOrigin':'https://api-new.example.com'}),
      (previous,{...config('a',now),'imageOrigin':'https://images-new.example.com'}),
      (NppRoute.parse({...config('a',now),'revision':2},'NPP-A',clock:now).confirmedSelection,config('a',now)),
    ]){
      final memory=Memory()..selection=entry.$1;
      final stores=<String,Store>{};
      await tester.pumpWidget(NppCustomerApp(key:UniqueKey(),memory:memory,
        resolver:(_)async=>NppRoute.parse(entry.$2,'NPP-A',clock:now),
        storeFactory:(route)=>stores.putIfAbsent(route.id,Store.new),
        apiFactory:(route)=>Api(route.id)));
      await tester.pumpAndSettle();
      expect(find.text('Xác nhận'),findsOneWidget);
      expect(stores,isEmpty);
      expect(memory.selection,entry.$1);
      await tester.pumpWidget(const SizedBox.shrink());
    }
  });
  testWidgets('failed switch marker keeps the current route and does not clear the session',(tester)async{
    final memory=Memory()..selection=fixture('a',DateTime.now()).confirmedSelection..failClear=true;
    final store=Store();
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(_)async=>fixture('a',DateTime.now()),storeFactory:(_)=>store,apiFactory:(_)=>Api('a')));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Đổi nơi đặt hàng'));await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton,'Đổi nơi đặt hàng'));await tester.pumpAndSettle();
    expect(memory.code,'NPP-A');
    expect(store.clears,0);
    expect(find.byTooltip('Đổi nơi đặt hàng'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('interrupted switch clears only the old scope before permitting route choice',(tester)async{
    final old=fixture('a',DateTime.now()),other=fixture('b',DateTime.now());
    final memory=Memory()..selection='cleanup:${old.namespace}'..link='NPP-A';
    final a=Store()..token='old.signed'..failClear=true;
    final b=Store()..token='other.signed';
    final scopes=<String>[];
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(_)async=>old,
      cleanupStoreFactory:(scope){scopes.add(scope);return scope==old.namespace?a:b;},
      storeFactory:(_)=>a,apiFactory:(_)=>GateApi()));
    await tester.pumpAndSettle();
    expect(memory.selection,'cleanup:${old.namespace}');
    expect(find.text('Thử lại'),findsOneWidget);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton,'Tiếp tục')).onPressed,isNull);
    expect(a.token,'old.signed');
    a.failClear=false;
    await tester.tap(find.text('Thử lại'));await tester.pumpAndSettle();
    expect(scopes,[old.namespace,old.namespace]);
    expect(a.token,isNull);
    expect(b.token,'other.signed');
    expect(other.namespace,isNot(old.namespace));
    expect(memory.selection,isNull);
    expect(find.text('Xác nhận'),findsOneWidget);
    await tester.tap(find.text('Xác nhận'));await tester.pumpAndSettle();
    expect(find.widgetWithText(FilledButton,'Đăng nhập'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('switch from confirmed A to QR B creates a separate session store',(tester)async{
    final memory=Memory(),stores=<String,Store>{},api=<String,Api>{};
    await tester.pumpWidget(NppCustomerApp(memory:memory,
      resolver:(code)async=>fixture(code=='NPP-A'?'a':'b',DateTime.now()),
      storeFactory:(route)=>stores.putIfAbsent(route.id,Store.new),
      apiFactory:(route)=>api.putIfAbsent(route.id,()=>Api(route.id))));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField),'NPP-A');
    await tester.tap(find.text('Tiếp tục'));await tester.pumpAndSettle();
    expect(find.text('NPP a'),findsOneWidget);
    await tester.tap(find.text('Xác nhận'));await tester.pumpAndSettle();
    expect(memory.code,'NPP-A');
    expect(stores.keys,['npp-a']);
    stores['npp-a']!.beforeClear=()=>expect(memory.selection,'cleanup:${fixture('a',DateTime.now()).namespace}');
    await tester.tap(find.byTooltip('Đổi nơi đặt hàng'));await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton,'Đổi nơi đặt hàng'));await tester.pumpAndSettle();
    expect(stores['npp-a']!.clears,1);
    expect(memory.code,isNull);
    await tester.tap(find.text('Quét QR'));await tester.pumpAndSettle();
    expect(find.text('NPP b'),findsOneWidget);
    await tester.tap(find.text('Xác nhận'));await tester.pumpAndSettle();
    expect(memory.code,'NPP-B');
    expect(stores.keys,['npp-a','npp-b']);
    expect(identical(stores['npp-a'],stores['npp-b']),isFalse);
    expect(api['npp-b']!.calls,isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
