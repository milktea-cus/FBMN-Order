import 'dart:async';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';

class MemoryStore implements SessionStore {
  MemoryStore(this.value);
  String? value;
  bool failWrite = false;
  int writes = 0;
  @override
  Future<String?> read() async => value;
  @override
  Future<void> write(String token) async {
    if (failWrite) throw const AuthFailure('storage');
    writes++;
    value = token;
  }
  @override
  Future<void> clear() async { value = null; }
}

class FixtureApi implements AuthApi {
  final used = <String?>[];
  Future<AuthReply> Function(String?) reply = (_) async => const AuthReply({'ok': true});
  @override
  Future<AuthReply> call(String path, {String method = 'GET',
    Map<String,Object?>? body, String? token}) {
    used.add(token);
    return reply(token);
  }
}

class BrokenHttpClient implements HttpClient {
  int opens = 0;
  int closes = 0;
  @override
  set connectionTimeout(Duration? duration) {}
  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async {
    opens++;
    throw const SocketException('fixture');
  }
  @override
  void close({bool force = false}) { closes++; }
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  test('NPP switch fence rejects new checkout, never discards pending order, and can release',()async{
    final attempt=CheckoutAttempt();
    final reply=Completer<Map<String,dynamic>>();
    final pending=attempt.submit({'id':'first'},(_)=>reply.future);
    expect(attempt.tryFenceForSwitch(),false);
    reply.complete({'ok':true});
    await pending;
    expect(attempt.tryFenceForSwitch(),true);
    await expectLater(attempt.submit({'id':'second'},(_)async=>throw StateError('unexpected dispatch')),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_check')));
    expect(attempt.pending,isNull);
    attempt.releaseSwitchFence();
    expect(await attempt.submit({'id':'third'},(_)async=>{'ok':true}),{'ok':true});
    attempt.close();
    expect(attempt.tryFenceForSwitch(),false);
    attempt.dispose();
  });

  test('business permission and transient failures do not invalidate session', () {
    for (final error in [const AuthFailure('forbidden',403), const AuthFailure('origin_not_allowed',403),
      const AuthFailure('auth_rejected',401), const AuthFailure('try_later',429),
      const AuthFailure('auth_unavailable',503), const AuthFailure('unavailable')]) {
      expect(error.invalidSession, isFalse);
    }
    for (final error in [const AuthFailure('unauthorized',401),const AuthFailure('wrong_role',403),
      const AuthFailure('account_unavailable',403), const AuthFailure('email_not_verified',403),
      const AuthFailure('account_conflict',409)]) {
      expect(error.invalidSession, isTrue);
    }
  });

  test('renewed credential is persisted and existing dialog handle resolves new token', () async {
    final store = MemoryStore('old.signed');
    final api = FixtureApi();
    var invalid = 0;
    final session = SessionManager(api,store,'old.signed',onInvalid:(_)=>invalid++,onStorageFailure:()=>fail('storage'));
    api.reply = (_) async => const AuthReply({'ok':true},token:'new.signed');
    await session.call('/api/v1/me/profile',token:session.handle);
    expect(store.value,'new.signed');
    api.reply = (_) async => throw const AuthFailure('invalid_field',400,'newer.signed');
    await expectLater(session.call('/api/v1/me/profile',method:'PATCH',token:session.handle),throwsA(isA<AuthFailure>()));
    expect(store.value,'newer.signed');
    api.reply = (_) async => throw const AuthFailure('forbidden',403);
    await expectLater(session.call('/api/v1/me/profile',token:session.handle),throwsA(isA<AuthFailure>()));
    expect(api.used,['old.signed','new.signed','newer.signed']);
    expect(invalid,0);
    await session.close();
  });

  test('price denial preserves a renewed credential without unlocking prices', () async {
    final store=MemoryStore('old.signed');
    final api=FixtureApi();
    final session=SessionManager(api,store,'old.signed',priceAccess:(true,1),
      onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>fail('storage'));
    api.reply=(_)async=>throw const AuthFailure('price_approval_required',403,'rotated.signed');
    await expectLater(session.call('/api/v1/me/cart',token:session.handle),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','price_approval_required')));
    expect(store.value,'rotated.signed');
    expect(session.canViewPrice,isFalse);
    expect(session.invalidated,isFalse);
    api.reply=(_)async=>throw const AuthFailure('forbidden',403,'rejected.signed');
    await expectLater(session.call('/api/v1/me/profile',token:session.handle),throwsA(isA<AuthFailure>()));
    expect(store.value,'rotated.signed');
    api.reply=(_)async=>const AuthReply({'orders':[]});
    await session.call('/api/v1/me/orders',token:session.handle);
    expect(api.used,['old.signed','rotated.signed','rotated.signed']);
    expect(sessionRenewalAllowed(403,'price_approval_required'),isTrue);
    expect(sessionRenewalAllowed(401,'price_approval_required'),isFalse);
    expect(sessionRenewalAllowed(403,'wrong_role'),isFalse);
    await session.close();
  });

  test('native push and catalog capability denials preserve validated session renewal', () async {
    final store=MemoryStore('old.signed');
    final api=FixtureApi();
    final session=SessionManager(api,store,'old.signed',
      onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>fail('storage'));
    api.reply=(_)async=>throw const AuthFailure('customer_push_relay_required',403,'push-rotated.signed');
    await expectLater(session.call('/api/v1/me/devices/register',method:'POST',token:session.handle),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','customer_push_relay_required')));
    expect(store.value,'push-rotated.signed');
    await expectLater(session.request(session.handle,(_)async=>
      throw const AuthFailure('catalog_owner_required',403,'staff-rotated.signed')),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','catalog_owner_required')));
    expect(store.value,'staff-rotated.signed');
    expect(session.invalidated,isFalse);
    expect(sessionRenewalAllowed(401,'catalog_owner_required'),isFalse);
    expect(sessionRenewalAllowed(403,'forbidden'),isFalse);
    await session.close();
  });

  test('late rejection or success cannot overwrite or invalidate a renewed token', () async {
    final store = MemoryStore('old.signed');
    final api = FixtureApi();
    var invalid = 0;
    final session = SessionManager(api,store,'old.signed',onInvalid:(_)=>invalid++,onStorageFailure:()=>fail('storage'));
    final stale = Completer<AuthReply>();
    final staleSuccess = Completer<AuthReply>();
    final current = Completer<AuthReply>();
    final pending = [stale,staleSuccess,current];
    api.reply = (_) => pending.removeAt(0).future;
    final first = session.call('/api/v1/me',token:session.handle);
    final second = session.call('/api/v1/me',token:session.handle);
    final third = session.call('/api/v1/me',token:session.handle);
    final failure = expectLater(first,throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_changed')));
    await Future<void>.delayed(Duration.zero);
    current.complete(const AuthReply({'ok':true},token:'new.signed'));
    await third;
    stale.completeError(const AuthFailure('unauthorized',401));
    staleSuccess.complete(const AuthReply({'ok':true},token:'stale.signed'));
    await failure;
    await second;
    expect(store.value,'new.signed');
    expect(store.writes,1);
    expect(invalid,0);
    await session.close();
  });

  test('logout fences a late renewal and blocks calls from old scope', () async {
    final store = MemoryStore('old.signed');
    final api = FixtureApi();
    final result = Completer<AuthReply>();
    api.reply = (_) => result.future;
    final session = SessionManager(api,store,'old.signed',onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>fail('storage'));
    final pending = session.call('/api/v1/me',token:session.handle);
    final check = expectLater(pending,throwsA(isA<AuthFailure>()));
    await Future<void>.delayed(Duration.zero);
    await session.close();
    await store.clear();
    result.complete(const AuthReply({'ok':true},token:'new.signed'));
    await check;
    expect(store.value,isNull);
    expect(store.writes,0);
    await expectLater(session.call('/api/v1/me',token:session.handle),throwsA(isA<AuthFailure>()));
  });

  test('sign-out drains late success and error renewals without persisting either', () async {
    final store = MemoryStore('old.signed');
    final api = FixtureApi();
    final success = Completer<AuthReply>();
    final failure = Completer<AuthReply>();
    final pending = [success, failure];
    api.reply = (_) => pending.removeAt(0).future;
    final session = SessionManager(api,store,'old.signed',
      onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>fail('storage'));
    final a = session.call('/api/v1/me/profile',token:session.handle);
    final b = session.call('/api/v1/me/invoice',token:session.handle);
    final aCheck = expectLater(a,throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_changed')));
    final bCheck = expectLater(b,throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_changed')));
    await Future<void>.delayed(Duration.zero);
    expect(api.used,['old.signed','old.signed']);
    await session.close(forSignOut:true);
    await store.clear();
    var drained = false;
    final cleanup = session.drainSignOutTokens().then((tokens) { drained = true; return tokens; });
    await Future<void>.delayed(Duration.zero);
    expect(drained,isFalse);
    expect(store.value,isNull);
    success.complete(const AuthReply({'ok':true},token:'late.signed'));
    failure.completeError(const AuthFailure('price_approval_required',403,'error.signed'));
    await aCheck;
    await bCheck;
    expect(await cleanup,unorderedEquals(['old.signed','late.signed','error.signed']));
    expect(store.value,isNull);
    expect(store.writes,0);
    await expectLater(session.call('/api/v1/me',token:session.handle),throwsA(isA<AuthFailure>()));
    expect(api.used.length,2);
  });

  test('foreground validation invalidates the scope and fences late successful replies', () async {
    final store = MemoryStore('old.signed');
    final api = FixtureApi();
    final late = Completer<AuthReply>();
    final observed = <AuthFailure>[];
    api.reply = (_) => late.future;
    final session = SessionManager(api,store,'old.signed',
      onInvalid:observed.add,onStorageFailure:()=>fail('storage'));
    final pending = session.call('/api/v1/me/profile',token:session.handle);
    final check = expectLater(pending,throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_changed')));
    await Future<void>.delayed(Duration.zero);
    session.pause();
    api.reply = (_) async => throw const AuthFailure('unauthorized',401);
    final expected = AuthAccount.fromReply(const AuthReply({'user':{'id':'one','email':'test@example.invalid','role':'ADMIN'}}));
    await expectLater(session.validate('/api/v1/admin/session',expected),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','unauthorized')));
    expect(session.invalidated,isTrue);
    expect(observed.map((e)=>e.code),['unauthorized']);
    session.allow();
    late.complete(const AuthReply({'ok':true},token:'late.signed'));
    await check;
    expect(store.value,'old.signed');
    await expectLater(session.call('/api/v1/me/profile',token:session.handle),throwsA(isA<AuthFailure>()));
    expect(api.used.length,2);
    await session.close();
    await store.clear();
    expect(store.value,isNull);
  });

  test('pending foreground check blocks requests and releases only after validation', () async {
    final store = MemoryStore('old.signed');
    final api = FixtureApi();
    final session = SessionManager(api,store,'old.signed',onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>fail('storage'));
    session.pause();
    final pending = session.call('/api/v1/me/profile',token:session.handle);
    await Future<void>.delayed(Duration.zero);
    expect(api.used,isEmpty);
    session.allow();
    await pending;
    expect(api.used,['old.signed']);
    session.pause();
    final blocked = session.call('/api/v1/me/profile',token:session.handle);
    final check = expectLater(blocked,throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_check')));
    session.lock();
    await check;
    expect(api.used,['old.signed']);
    await session.close();
  });

  test('draft PUT distinguishes local session rejection from transport failure', () async {
    final store=MemoryStore('old.signed');
    final api=FixtureApi();
    final session=SessionManager(api,store,'old.signed',
      onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>fail('storage'));
    const body=<String,Object?>{'version':null,'items':[]};
    session.pause();
    final pending=session.transferDraftCart(session.handle,body);
    final check=expectLater(pending,throwsA(isA<DraftTransferNotDispatched>()
      .having((e)=>e.code,'code','session_check')
      .having(draftTransferRejected,'safe to release',isTrue)));
    await Future<void>.delayed(Duration.zero);
    session.lock();
    await check;
    expect(api.used,isEmpty);
    session.allow();
    // Identical error code after invocation is NOT proof of non-dispatch.
    api.reply=(_)async=>throw const AuthFailure('session_check');
    await expectLater(session.transferDraftCart(session.handle,body),
      throwsA(isA<AuthFailure>().having(draftTransferRejected,'safe to release',isFalse)));
    expect(api.used,['old.signed']);
    api.reply=(_)async=>throw const AuthFailure('cart_limit',400);
    await expectLater(session.transferDraftCart(session.handle,body),
      throwsA(isA<AuthFailure>().having(draftTransferRejected,'safe to release',isTrue)));
    expect(api.used.length,2);
    await session.close();
  });

  test('price denial hides prices even when saving its renewed credential fails', () async {
    final store=MemoryStore('old.signed')..failWrite=true;
    final api=FixtureApi();
    var changes=0, storageFailures=0;
    final session=SessionManager(api,store,'old.signed',priceAccess:(true,1),
      onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>storageFailures++,
      onPriceAccessChanged:()=>changes++);
    final revision=session.readRevision(ReadDomain.products);
    api.reply=(_)async=>throw const AuthFailure('price_approval_required',403,'rotated.signed');
    await expectLater(session.call('/api/v1/me/cart',token:session.handle),
      throwsA(isA<AuthFailure>().having((e)=>e.code,'code','storage')));
    expect(session.canViewPrice,isFalse);
    expect(changes,1);
    expect(session.readRevision(ReadDomain.products),greaterThan(revision));
    expect(storageFailures,1);
    expect(store.value,'old.signed');
    expect(session.invalidated,isFalse);
    await session.close();
  });

  test('secure renewal write failure locks the scope rather than losing credential silently', () async {
    final store = MemoryStore('old.signed')..failWrite=true;
    final api = FixtureApi()..reply=(_) async => const AuthReply({'ok':true},token:'new.signed');
    var storageFailures = 0;
    final session = SessionManager(api,store,'old.signed',onInvalid:(_)=>fail('invalid'),onStorageFailure:()=>storageFailures++);
    await expectLater(session.call('/api/v1/me',token:session.handle),throwsA(isA<AuthFailure>().having((e)=>e.code,'code','storage')));
    expect(storageFailures,1);
    expect(store.value,'old.signed');
    await expectLater(session.call('/api/v1/me',token:session.handle),throwsA(isA<AuthFailure>().having((e)=>e.code,'code','session_check')));
    expect(api.used.length,1);
    await session.close();
  });

  test('HTTP client is reused across requests including failures and closed by owner', () async {
    final client = BrokenHttpClient();
    var created = 0;
    final api = TandoAuthApi(origin:'https://api.example.invalid',clientFactory:(){created++;return client;});
    for (var i=0;i<2;i++) {
      await expectLater(api.call('/api/v1/me',token:'fixture.signed'),throwsA(isA<AuthFailure>()));
    }
    expect(created,1);
    expect(client.opens,2);
    expect(client.closes,0);
    api.close();
    expect(client.closes,1);
    await expectLater(api.call('/api/v1/me'),throwsA(isA<AuthFailure>()));
    expect(created,1);
  });
}
