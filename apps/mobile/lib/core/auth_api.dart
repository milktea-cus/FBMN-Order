import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart' show ChangeNotifier, ValueListenable, ValueNotifier, kIsWeb, mapEquals;
import 'auth_contract.dart';
import 'customer_offline.dart';
import 'platform/auth_transport_unsupported.dart'
    if (dart.library.io) 'platform/auth_transport_io.dart'
    if (dart.library.js_interop) 'platform/auth_transport_web.dart';
import 'platform/session_store_android.dart';
import 'platform/browser_session_factory.dart';

export 'auth_contract.dart';
export 'customer_offline.dart';
export 'platform/auth_transport_unsupported.dart'
    if (dart.library.io) 'platform/auth_transport_io.dart'
    if (dart.library.js_interop) 'platform/auth_transport_web.dart';
export 'platform/session_store_android.dart';

part 'session_read_cache.dart';

SessionStore defaultSessionStore() => kIsWeb ? createBrowserStore() : AndroidSessionStore();

// Keep the existing Android login generation during renewal, but never permit
// a stale response to replace a different secure-store credential.
Future<void> rotateSession(SessionStore store, String expected, String token) async {
  if (!validSessionToken(token)) throw const AuthFailure('storage');
  if (store is AndroidSessionStore) {
    await store.rotate(expected, token);
  } else {
    if (await store.read() != expected) throw const AuthFailure('storage');
    await store.write(token);
  }
}

/// RAM-only exact checkout request for one confirmed login, independent of
/// price-bearing page lifetimes. A remount must neither lose an ambiguous
/// checkout nor dispatch a second request while the first is still running.
class CheckoutAttempt extends ChangeNotifier {
  Map<String,Object?>? _pending;
  Map<String,Object?>? get pending => _pending;
  bool _sending = false, _closed = false, _switchFenced = false;
  bool get sending => _sending;

  // Synchronous admission fence: no checkout may start during an async NPP
  // selection write. An ambiguous or sending order always takes precedence.
  bool tryFenceForSwitch() {
    if (_closed || _switchFenced || _sending || _pending != null) return false;
    _switchFenced = true;
    return true;
  }

  void releaseSwitchFence() {
    if (!_closed) _switchFenced = false;
  }

  Future<Map<String,dynamic>> submit(Map<String,Object?> payload,
      Future<Map<String,dynamic>> Function(Map<String,Object?>) dispatch) async {
    if (_closed) throw const AuthFailure('session_changed');
    if (_switchFenced) throw const AuthFailure('session_check');
    if (_sending || (_pending != null && !mapEquals(_pending,payload))) {
      throw const AuthFailure('order_conflict');
    }
    final exact = _pending ??= Map<String,Object?>.unmodifiable(payload);
    _sending = true;
    notifyListeners();
    try {
      final order = await dispatch(exact);
      if (_closed) throw const AuthFailure('session_changed');
      _pending = null;
      return order;
    } catch (error) {
      // Preserve the previous behavior for definitive business rejections.
      // A missing response or local session/transport failure is ambiguous.
      if (!_closed && error is AuthFailure && error.status >= 400 && error.status < 500) {
        _pending = null;
      }
      rethrow;
    } finally {
      if (!_closed) {
        _sending = false;
        notifyListeners();
      }
    }
  }

  void close() {
    _closed = true;
    _pending = null;
    _sending = false;
  }
}

/// One scope per confirmed login. Widgets may hold the original handle across
/// navigation, dialogs and renewal; only this scope supplies the live credential.
/// No auth cache, no automatic replay of a business mutation.
class SessionManager implements AuthApi {
  SessionManager(this.transport, this.store, this.handle,
    {required this.onInvalid, required this.onStorageFailure, Duration Function()? cacheClock,
      PriceAccess? priceAccess, this.onPriceAccessChanged, this.staffScoped=false})
      : _token = handle, _reads = _SessionReadCache(cacheClock), _priceAccess = priceAccess;
  final bool staffScoped;
  final void Function()? onPriceAccessChanged;
  final checkoutAttempt = CheckoutAttempt();
  PriceAccess? _priceAccess;
  bool _priceDenied = false;
  // An explicit denial has no revision. Fence every request started before
  // observing it, including responses newer than the last known approval.
  int _priceDenialEpoch = 0;
  bool? get canViewPrice => _priceDenied ? false : _priceAccess?.$1;
  int priceAccessViewEpoch = 0;

  void _priceChanged() {
    priceAccessViewEpoch++;
    invalidateReads({ReadDomain.products, ReadDomain.cart, ReadDomain.history});
    onPriceAccessChanged?.call();
  }

  // Apply a server denial before any credential persistence can fail.
  void _observePriceDenial(AuthFailure error) {
    if (error.code != 'price_approval_required' || error.status != 403 || _closed || invalidated) return;
    final changed = canViewPrice != false;
    _priceDenialEpoch++;
    _priceDenied = true;
    if (changed) _priceChanged();
  }

  // Never reopen a price-bearing page from a superseded response.
  void _observePriceAccess(PriceAccess? next, int startedAt) {
    final old = _priceAccess;
    if (next == null) return;
    if (old != null && (next.$2 < old.$2 ||
        (next.$2 == old.$2 && next.$1 != old.$1))) {
      throw const AuthFailure('data_changed');
    }
    if (next.$1 && startedAt != _priceDenialEpoch) {
      throw const AuthFailure('data_changed');
    }
    // A denial followed by an equally unpriced reply is confirmation, not
    // a permission change. Remounting on that pair creates a cart/home loop.
    final visibleChanged = canViewPrice != next.$1;
    final approvedRevisionChanged = next.$1 && next != old;
    _priceAccess = next;
    _priceDenied = false;
    if (visibleChanged || approvedRevisionChanged) _priceChanged();
  }
  final AuthApi transport;
  final SessionStore store;
  final String handle;
  final void Function(AuthFailure) onInvalid;
  final void Function() onStorageFailure;
  final _SessionReadCache _reads;
  late final CustomerOffline? offline = kIsWeb && store is BrowserSessionStore && browserAccountId(handle)!=null
      ? CustomerOffline(handle) : null;
  // RAM-only badge for this validated login; no optimistic count or polling.
  final _cartQuantity = ValueNotifier<int?>(null);
  int? _cartQuantityRevision;
  ValueListenable<int?> get cartQuantity => _cartQuantity;
  bool get cartQuantityCurrent => _cartQuantity.value != null &&
      _cartQuantityRevision == readRevision(ReadDomain.cart);

  void _observeCart(String path, AuthReply reply) {
    if (_closed || invalidated ||
        (path != '/api/v1/me/cart' &&
          !RegExp(r'^/api/v1/me/orders/[A-Za-z0-9_-]{1,100}/reorder$').hasMatch(path))) {
      return;
    }
    final cart = reply.data['cart'];
    if (cart is! Map) return;
    final lines = cart['lines'];
    if (lines is! List || lines.length > 40) return;
    var quantity = 0;
    for (final line in lines) {
      if (line is! Map) return;
      final n = line['quantity'];
      if (n is! int || n < 1 || n > 999) return;
      quantity += n;
    }
    _cartQuantityRevision = readRevision(ReadDomain.cart);
    _cartQuantity.value = quantity;
  }
  Stream<Set<ReadDomain>> get readChanges => _reads.changes.stream;
  int readRevision(ReadDomain domain) => _reads.revisions[domain] ?? 0;
  Duration get readTime => _reads.clock();
  int readExpiryRevision(ReadDomain domain) => _reads.expiryRevision(domain);
  void invalidateReads(Set<ReadDomain> domains, {bool notify = true}) {
    if (!_closed && !invalidated) {
      _reads.invalidate(domains, notify: notify);
      if (domains.contains(ReadDomain.cart)) _cartQuantity.value = null;
    }
  }
  String _token;
  String get currentToken => _token;
  bool _closed = false;
  bool _blocked = false;
  AuthFailure? _rejection;
  bool get invalidated => _rejection != null;
  Completer<bool>? _ready;
  Future<void> _writes = Future<void>.value();
  final _inFlight = <Completer<void>>{};
  // Only distinct, not-yet-adopted credentials. These are memory-only sign-out
  // candidates, never an alternative credential for a business request.
  final _cleanupRenewals = <String>{};
  bool _signOutRequested = false;

  void _observeRenewal(String used, String? next) {
    if (next != null && next != used && next != _token &&
        validSessionToken(next) && (!_closed || _signOutRequested)) {
      _cleanupRenewals.add(next);
    }
  }

  void pause() {
    if (_closed || invalidated) return;
    _blocked = true;
    _ready ??= Completer<bool>();
  }

  void allow() {
    if (_closed || invalidated) return;
    _blocked = false;
    _ready?.complete(true);
    _ready = null;
  }

  void lock() {
    _blocked = true;
    _ready?.complete(false);
    _ready = null;
  }

  void _reject(AuthFailure error) {
    if (_closed || invalidated) return;
    _rejection = error;
    checkoutAttempt.close();
    offline?.close();
    _reads.clear();
    _cartQuantity.value = null;
    lock();
    onInvalid(error);
  }

  Future<void> close({bool forSignOut = false}) async {
    if (forSignOut) _signOutRequested = true;
    _closed = true;
    checkoutAttempt.close();
    offline?.close();
    _reads.clear();
    _cartQuantity.value = null;
    unawaited(_reads.changes.close());
    lock();
    // A native write already in progress must finish before clearing storage.
    // Network requests do not delay the local clear.
    await _writes;
  }

  /// Call after closing the scope and clearing local storage. All dispatched
  /// transports have their own deadlines (API 20s, homepage publish 120s, image upload 45s).
  /// No request can start after close; no late credential can reach storage.
  Future<List<String>> drainSignOutTokens() async {
    if (!_closed || !_signOutRequested) throw StateError('Scope is not signing out');
    await Future.wait(_inFlight.map((pending) => pending.future).toList());
    final tokens = <String>{..._cleanupRenewals.toList().reversed, _token}.toList();
    _cleanupRenewals.clear();
    return tokens;
  }

  Future<String> credential(String? token) async {
    if (_closed || token != handle) throw const AuthFailure('session_changed');
    final ready = _ready;
    if (ready != null && !await ready.future.timeout(const Duration(seconds: 20), onTimeout: () => false)) {
      throw const AuthFailure('session_check');
    }
    await _writes;
    if (_closed) throw const AuthFailure('session_changed');
    if (_blocked) throw const AuthFailure('session_check');
    return _token;
  }

  Future<void> _renew(String used, String? next) async {
    if (next == null || next == used || _closed || invalidated) return;
    final operation = _writes.then((_) async {
      if (_closed || invalidated || _token != used) return;
      try {
        await rotateSession(store, used, next);
        _token = next;
        _cleanupRenewals.remove(next);
      } catch (_) {
        lock();
        if (!_closed) onStorageFailure();
        throw const AuthFailure('storage');
      }
    });
    _writes = operation.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    await operation;
  }

  Future<AuthReply> request(String? token, Future<AuthReply> Function(String) send) async {
    final used = await credential(token);
    if (_closed) throw const AuthFailure('session_changed');
    if (_blocked) throw const AuthFailure('session_check');
    final pending = Completer<void>();
    _inFlight.add(pending);
    try {
      final reply = await send(used);
      _observeRenewal(used, reply.token);
      if (_closed || invalidated) throw const AuthFailure('session_changed');
      await _renew(used, reply.token);
      if (_closed || invalidated) throw const AuthFailure('session_changed');
      return reply;
    } on AuthFailure catch (error) {
      if (!error.invalidSession && sessionRenewalAllowed(error.status,error.code)) {
        _observeRenewal(used, error.renewedToken);
      }
      if (_closed) throw const AuthFailure('session_changed');
      _observePriceDenial(error);
      // A late rejection from a superseded credential cannot wipe its successor.
      if (error.invalidSession) {
        await _writes;
        if (_closed || used != _token) throw const AuthFailure('session_changed');
        _reject(error);
      } else if (sessionRenewalAllowed(error.status,error.code)) {
        await _renew(used, error.renewedToken);
      }
      rethrow;
    } finally {
      _inFlight.remove(pending);
      pending.complete();
    }
  }

  Future<AuthAccount> validate(String path, AuthAccount expected) async {
    await _writes;
    if (_closed) throw const AuthFailure('session_changed');
    final rejection = _rejection;
    if (rejection != null) throw rejection;
    final used = _token;
    final priceEpoch = _priceDenialEpoch;
    if (await store.read() != used) throw const AuthFailure('storage');
    if (_closed) throw const AuthFailure('session_changed');
    final pending = Completer<void>();
    _inFlight.add(pending);
    try {
      final reply = await transport.call(path, token: used);
      _observeRenewal(used, reply.token);
      if (_closed) throw const AuthFailure('session_changed');
      final account = AuthAccount.fromReply(reply);
      if (account.role != expected.role || account.adminRole != expected.adminRole) throw const AuthFailure('wrong_role', 403);
      if (account.id != expected.id) throw const AuthFailure('unauthorized', 401);
      await _renew(used, reply.token);
      if (_closed) throw const AuthFailure('session_changed');
      final lateRejection = _rejection;
      if (lateRejection != null) throw lateRejection;
      _observePriceAccess(account.priceAccess, priceEpoch);
      return account;
    } on AuthFailure catch (error) {
      if (!error.invalidSession && sessionRenewalAllowed(error.status,error.code)) {
        _observeRenewal(used, error.renewedToken);
      }
      await _writes;
      if (_closed || used != _token) throw const AuthFailure('session_changed');
      // Generic role error compatibility is limited to the session endpoint.
      final failure = error.status == 403 && error.code == 'forbidden'
          ? const AuthFailure('wrong_role', 403) : error;
      if (failure.invalidSession) _reject(failure);
      throw failure;
    } finally {
      _inFlight.remove(pending);
      pending.complete();
    }
  }

  /// Only the draft transfer needs proof that a local session barrier
  /// rejected the PUT before transport invocation. After dispatch, preserve
  /// all original errors, even if their code matches a local rejection.
  Future<AuthReply> transferDraftCart(String token, Map<String,Object?> body) async {
    var dispatched=false;
    try {
      return await _call('/api/v1/me/cart',method:'PUT',body:body,token:token,
        onDispatch:()=>dispatched=true);
    } on AuthFailure catch (error) {
      if(!dispatched)throw DraftTransferNotDispatched(error);
      rethrow;
    }
  }

  @override
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token}) =>
    _call(path,method:method,body:body,token:token);

  Future<AuthReply> _call(String path, {required String method,
      Map<String,Object?>? body,String? token,void Function()? onDispatch}) async {
    // A reassignment can be made remotely: STAFF must re-authorize each request.
    final policy = _readPolicy(path, method, body);
    Future<AuthReply> send() async {
      final priceEpoch = _priceDenialEpoch;
      final reply = await request(token, (used) {
        onDispatch?.call();
        return transport.call(path, method: method, body: body, token: used);
      });
      _observePriceAccess(priceAccessFrom(reply.data), priceEpoch);
      return reply;
    }
    if (staffScoped && policy?.$1 == ReadDomain.notifications) {
      // Never cache staff reads, but do not publish data from before a local write.
      return _reads.liveRead(ReadDomain.notifications, send);
    }
    if (!staffScoped && policy != null) {
      // A cache hit must not bypass the existing session barrier, including
      // storage rotation and foreground revalidation. Never key on a bearer.
      await credential(token);
      if (invalidated) throw const AuthFailure('session_changed');
      for (var attempt = 0; attempt < 3; attempt++) {
        final revision = readRevision(policy.$1);
        final reply = await _reads.read(policy, path, method, body, send);
        await credential(token);
        if (invalidated) throw const AuthFailure('session_changed');
        if (readRevision(policy.$1) == revision) {
          if (policy.$1 == ReadDomain.cart) _observeCart(path, reply);
          return reply;
        }
      }
      throw const AuthFailure('data_changed');
    }
    final domains = _writeDomains(path, method, body);
    if (domains.isEmpty) return send();
    await credential(token);
    if (invalidated) throw const AuthFailure('session_changed');
    final write = _reads.beginWrite(domains);
    final cartRevision = domains.contains(ReadDomain.cart) ? readRevision(ReadDomain.cart) : null;
    // The previous quantity is no longer confirmed once a cart write starts.
    // Do not notify readChanges at beginWrite or issue a second GET here.
    if (cartRevision != null) _cartQuantity.value = null;
    AuthReply? result;
    try {
      final reply = await send();
      result = reply;
      return reply;
    } finally {
      // Overlapping writes can commit in a different order from their replies.
      // Let the existing invalidation reconcile the count in that case.
      final unchanged = cartRevision != null && readRevision(ReadDomain.cart) == cartRevision;
      _reads.endWrite(domains, write);
      if (unchanged && !_reads.hasWrites(ReadDomain.cart) && result != null) {
        _observeCart(path, result);
      }
      // Hide the previous count when a write has left the cart uncertain.
      // A failed reconciliation must not leave an outdated number visible.
      if (cartRevision != null && !cartQuantityCurrent) {
        _cartQuantity.value = null;
      }
    }
  }
}

bool supportsNativeAuth(AuthApi api) => !kIsWeb && (api is TandoAuthApi ||
    (api is SessionManager && api.transport is TandoAuthApi));
