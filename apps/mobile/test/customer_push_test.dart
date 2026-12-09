import 'dart:async';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/customer_push.dart';
import 'package:tando/core/notification_panel.dart';
import 'package:tando/core/npp_customer.dart';

class MemoryStore implements SessionStore{
  String? token='session-a';
  @override Future<String?> read()async=>token;
  @override Future<void> write(String value)async{token=value;}
  @override Future<void> clear()async{token=null;}
}
class RelayApi implements AuthApi,CustomerPushTarget{
  @override String get pushInstanceId=>'npp-a';
  @override String get pushNamespace=>'npp-a|https://api-a.example.com|https://auth-a.example.com/db/auth';
  final calls=<String>[];
  final tokens=<String?>[];
  final bodies=<Map<String,Object?>>[];
  bool known=false,active=false,renew=false,leakNonce=false;
  int revision=0;
  Future<void> Function(String)? after;
  @override Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    expect(path,startsWith('/api/v1/me/relay/'));expect(method,'POST');
    final endpoint=path.split('/').last;
    calls.add(endpoint);tokens.add(token);bodies.add(body!);
    expect(body['instanceId'],'npp-a');expect(body['userId'],'customer-a');
    await after?.call(endpoint);
    if(endpoint=='status'){
      return AuthReply({'bindingRevision':revision,'active':active},token:renew?'renewed-session':null);
    }
    if(endpoint=='challenge'){
      return AuthReply({'challengeId':'challenge-a',
        'expiresAt':DateTime.now().toUtc().add(const Duration(minutes:2)).toIso8601String(),
        if(leakNonce)'nonce':'forbidden-http-nonce'});
    }
    if(endpoint=='register'){
      if(!known&&body['challengeNonce']==null){throw const AuthFailure('token_proof_required',409);}
      expect(body['expectedRevision'],revision);
      revision++;active=true;known=true;
      return AuthReply({'bindingRevision':revision,'active':true});
    }
    if(endpoint=='revoke'){
      if(body['expectedRevision']==revision&&active){revision++;active=false;}
      return AuthReply({'bindingRevision':revision,'active':active},token:'logout-renewal');
    }
    throw const AuthFailure('invalid_response');
  }
}
class NativeFixture{
  final calls=<MethodCall>[];
  final installation='a'*64;
  bool active=false,tokenCurrent=false,nonceReady=false,wrongInstance=false,bindResult=true;
  int revision=0,binds=0;
  int? attempted;
  Map<String,Object?>? cleanup;
  Map<String,Object?> signed(int epoch)=>{'instanceId':'npp-a','userId':'customer-a',
    'installationId':installation,'expectedRevision':epoch,'signature':'native-fixture'};
  void invalidate(){
    final ack=active?revision:null;
    cleanup={'scope':'npp-a|https://api-a.example.com|https://auth-a.example.com/db/auth',
      'status':attempted==null?null:signed(0),'fallback':ack==null?null:signed(ack),
      'candidates':<int>{?ack,?attempted,if(attempted!=null)attempted!+1}
        .where((epoch)=>epoch>0).map(signed).toList()};
    active=false;attempted=null;revision=0;
  }
  Future<void> Function(String)? after;
  Future<Object?> invoke(MethodCall call)async{
    calls.add(call);
    await after?.call(call.method);
    final args=call.arguments is Map?Map<String,dynamic>.from(call.arguments as Map):<String,dynamic>{};
    if(call.method=='customerPrepare'){
      expect(args['scope'],'npp-a|https://api-a.example.com|https://auth-a.example.com/db/auth');
      expect(args['userId'],'customer-a');
      return {'generation':'local-generation-a','installationId':installation,
        'active':active,'tokenCurrent':tokenCurrent,'bindingRevision':revision};
    }
    if(call.method=='customerProof'){
      expect(args['generation'],'local-generation-a');
      expect(args.containsKey('challengeNonce'),isFalse);
      if(args['challengeId']!=null&&!nonceReady){return null;}
      if(args['endpoint']!='status'){attempted=args['expectedRevision'] as int;}
      return {'instanceId':wrongInstance?'npp-b':'npp-a','installationId':installation,
        'userId':'customer-a','expectedRevision':args['expectedRevision'],
        'requestId':'request-${calls.length}','issuedAt':DateTime.now().toUtc().toIso8601String(),
        'publicKey':'native-fixture','signature':'native-fixture',
        if(args['endpoint']=='register'||args['endpoint']=='challenge')'token':'fcm-fixture-not-a-real-token',
        if(args['challengeId']!=null)'challengeId':args['challengeId'],
        if(args['challengeId']!=null)'challengeNonce':'A'*43};
    }
    if(call.method=='customerBind'){
      binds++;revision=args['bindingRevision'] as int;active=bindResult;attempted=null;return bindResult;
    }
    if(call.method=='customerCurrent'){return active&&revision==args['bindingRevision'];}
    if(call.method=='customerRevoke'){
      final snapshot=cleanup;cleanup=null;return snapshot;
    }
    throw StateError('Unexpected native method ${call.method}');
  }
}
void main(){
  final binding=TestWidgetsFlutterBinding.ensureInitialized();
  const channel=MethodChannel('vn.tando/push');
  late NativeFixture native;
  setUp((){
    native=NativeFixture();
    binding.defaultBinaryMessenger.setMockMethodCallHandler(channel,native.invoke);
  });
  tearDown(()=>binding.defaultBinaryMessenger.setMockMethodCallHandler(channel,null));
  test('FCM nonce is obtained only from the native receiver and every request uses the renewed login',()async{
    final api=RelayApi()..renew=true,store=MemoryStore();
    final session=SessionManager(api,store,'session-a',onInvalid:(_)=>fail('Unexpected logout'),onStorageFailure:()=>fail('Storage'));
    var waits=0;
    final ok=await registerCustomerPush(session,'session-a','customer-a',current:()=>true,wait:(_)async{
      waits++;native.nonceReady=true;
    });
    expect(ok,isTrue);expect(waits,1);expect(native.binds,1);
    expect(api.calls,['status','register','challenge','register']);
    expect(api.tokens,['session-a','renewed-session','renewed-session','renewed-session']);
    expect(store.token,'renewed-session');expect(native.revision,1);
    expect(api.bodies[1].containsKey('challengeNonce'),isFalse);
    expect(api.bodies.last['challengeNonce'],'A'*43);
    await session.close();
  });
  test('unchanged active binding does not advance the epoch or replay historical notifications',()async{
    final api=RelayApi()..known=true..active=true..revision=7;
    native.active=true;native.tokenCurrent=true;native.revision=7;
    expect(await registerCustomerPush(api,'session-a','customer-a',current:()=>true),isTrue);
    expect(api.calls,['status']);expect(native.binds,0);
  });
  test('restart after a lost bind response recovers with a signed status and a fresh epoch',()async{
    final api=RelayApi()..known=true..active=true..revision=7;
    expect(await registerCustomerPush(api,'session-a','customer-a',current:()=>true),isTrue);
    expect(api.calls,['status','register']);expect(api.bodies.last['expectedRevision'],7);
    expect(native.revision,8);expect(native.binds,1);
  });
  test('token rotation requires a new nonce and never reuses the cached active registration',()async{
    final api=RelayApi()..active=true..revision=4;
    native.active=true;native.revision=4;native.tokenCurrent=false;
    expect(await registerCustomerPush(api,'session-a','customer-a',current:()=>true,wait:(_)async{
      native.nonceReady=true;
    }),isTrue);
    expect(api.calls,['status','register','challenge','register']);expect(native.revision,5);
  });
  test('an HTTP nonce or a native proof for another NPP is rejected before binding',()async{
    final leaked=RelayApi()..leakNonce=true;
    await expectLater(registerCustomerPush(leaked,'session-a','customer-a',current:()=>true),throwsA(isA<AuthFailure>()));
    expect(native.binds,0);
    native.wrongInstance=true;
    final foreign=RelayApi();
    await expectLater(registerCustomerPush(foreign,'session-a','customer-a',current:()=>true),throwsA(isA<AuthFailure>()));
    expect(foreign.calls,isEmpty);
  });
  test('logout during nonce wait ends registration without a late native bind',()async{
    final api=RelayApi();var current=true;
    expect(await registerCustomerPush(api,'session-a','customer-a',current:()=>current,wait:(_)async{
      current=false;native.nonceReady=true;
    }),isFalse);
    expect(api.calls,['status','register','challenge']);expect(native.binds,0);
  });
  test('a closed login cannot report success after a delayed native current response',()async{
    final api=RelayApi()..active=true..known=true..revision=2;var current=true;
    native.active=true;native.tokenCurrent=true;native.revision=2;
    native.after=(method)async{if(method=='customerCurrent'){current=false;}};
    expect(await registerCustomerPush(api,'session-a','customer-a',current:()=>current),isFalse);
  });
  test('nonce wait is bounded; absent FCM proof never falls back to an HTTP nonce',()async{
    final api=RelayApi();var waits=0;
    expect(await registerCustomerPush(api,'session-a','customer-a',current:()=>true,wait:(_)async{waits++;}),isFalse);
    expect(waits,80);expect(native.binds,0);expect(api.calls,['status','register','challenge']);
  });
  test('native logout routes a pre-signed revoke only to the selected NPP and keeps renewal for sign-out',()async{
    final api=RelayApi()..revision=3..active=true;
    native.revision=3;native.active=true;native.invalidate();
    expect(await PushDevice.revoke(api,'session-a'),'logout-renewal');
    expect(api.calls,['revoke']);expect(api.bodies.single['expectedRevision'],3);
    expect(native.calls.map((c)=>c.method),['customerRevoke']);
  });
  for(final previous in [0,4]){
    test('logout drains a committed but unacknowledged registration (previous $previous)',()async{
      final api=RelayApi()..known=true..revision=previous..active=(previous>0)..renew=true;
      native.revision=previous;native.active=previous>0;
      final dispatched=Completer<void>(),release=Completer<void>();
      api.after=(endpoint)async{
        if(endpoint=='register'){dispatched.complete();await release.future;}
      };
      final session=SessionManager(api,MemoryStore(),'session-a',onInvalid:(_)=>fail('Unexpected invalidation'),
        onStorageFailure:()=>fail('Storage'));
      final registration=registerCustomerPush(session,'session-a','customer-a',current:()=>true);
      final rejected=expectLater(registration,throwsA(isA<AuthFailure>()));
      await dispatched.future;
      await session.close(forSignOut:true);
      native.invalidate();
      final drain=session.drainSignOutTokens();
      release.complete();
      final tokens=await drain;
      await rejected;
      expect(api.revision,previous+1);expect(api.active,isTrue);expect(native.binds,0);
      expect(await PushDevice.revoke(api,tokens.first),'logout-renewal');
      expect(api.calls.take(4),['status','register','status','revoke']);
      expect(api.bodies[3]['expectedRevision'],previous+1);
      expect(api.tokens[3],'renewed-session');
      expect(api.active,isFalse);expect(api.revision,previous+2);
      expect(native.active,isFalse);
    });
  }
  test('an uncommitted attempted epoch is never blindly revoked',()async{
    final api=RelayApi()..revision=4..active=true;
    native.revision=4;native.active=true;native.attempted=4;native.invalidate();
    await PushDevice.revoke(api,'session-a');
    expect(api.calls,['status','revoke']);
    expect(api.bodies.last['expectedRevision'],4);
    expect(api.active,isFalse);
  });
  test('unavailable status only revokes the acknowledged epoch, not the candidate',()async{
    final api=RelayApi()..revision=4..active=true;
    api.after=(endpoint)async{if(endpoint=='status'){throw const AuthFailure('unavailable',503);}};
    native.revision=4;native.active=true;native.attempted=4;native.invalidate();
    await PushDevice.revoke(api,'session-a');
    expect(api.calls,['status','revoke']);
    expect(api.bodies.last['expectedRevision'],4);
  });
  test('first registration with no committed epoch never sends a speculative revoke',()async{
    final api=RelayApi();
    native.attempted=0;native.invalidate();
    expect(await PushDevice.revoke(api,'session-a'),'session-a');
    expect(api.calls,['status']);
  });
  test('scoped NPP transport retains native auth capabilities and fences foreign Relay requests',()async{
    final now=DateTime.now().toUtc();
    final route=NppRoute.parse({'instanceId':'npp-a','code':'NPP-A','name':'NPP A','status':'active',
      'protocolVersion':1,'apiVersion':1,'apiOrigin':'https://api-a.example.com','authOrigin':'https://auth-a.example.com',
      'authIssuer':'https://auth-a.example.com/db/auth','imageOrigin':'https://img-a.example.com',
      'revision':1,'expiresAt':now.add(const Duration(hours:1)).toIso8601String()},'NPP-A',clock:now);
    final api=RelayApi(),bound=NppBoundApi(route,api);
    expect(supportsNativeAuth(bound),isTrue);expect(customerPushTarget(bound)?.pushNamespace,route.namespace);
    await expectLater(bound.call('/api/v1/me/relay/status',method:'POST',body:{'instanceId':'npp-b'},token:'session-a'),
      throwsA(isA<AuthFailure>()));
    expect(api.calls,isEmpty);bound.close();
  });
}
