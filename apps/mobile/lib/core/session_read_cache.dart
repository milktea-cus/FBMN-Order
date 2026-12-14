part of 'auth_api.dart';

/// Only explicitly audited read endpoints enter RAM. POST searches are reads;
/// no auth/session, push registration, export, import preview or mutation is cached.
enum ReadDomain { groups, products, crm, profile, orders, history, cart, reports, contact, notifications }

typedef _ReadPolicy = (ReadDomain, Duration);

_ReadPolicy? _readPolicy(String path, String method, Map<String, Object?>? body) {
  const prefix = '/api/v1/';
  if (!path.startsWith(prefix)) return null;
  final p = path.substring(prefix.length);
  final get = method == 'GET';
  final post = method == 'POST';
  final catalog = p.startsWith('catalog/') || p.startsWith('admin/catalog/');
  if (catalog) {
    if (get && p.endsWith('/groups')) return (ReadDomain.groups, const Duration(minutes: 30));
    // A customer reopening detail must see the current server price and
    // visibility policy. Keep the same mutation/revocation fence.
    if (get && RegExp(r'^catalog/products/[^/]+$').hasMatch(p)) {
      return (ReadDomain.products, Duration.zero);
    }
    if ((post && (p.endsWith('/products/search') || p.endsWith('/search-index'))) ||
        (get && RegExp(r'^admin/catalog/products/[^/]+$').hasMatch(p))) {
      return (ReadDomain.products, const Duration(minutes: 5));
    }
  }
  if (get && const {'me/profile','me/addresses','me/invoice','me/address-locations'}.contains(p)) {
    return (ReadDomain.profile, const Duration(minutes: 5));
  }
  if (get && p == 'me/cart') return (ReadDomain.cart, const Duration(seconds: 30));
  if (get && const {'me/contact','admin/settings/contact'}.contains(p)) {
    return (ReadDomain.contact, const Duration(minutes: 30));
  }
  if ((get && p == 'me/notifications') || (post && p == 'me/notifications/search')) {
    return (ReadDomain.notifications, const Duration(seconds: 120));
  }
  if (post && p == 'admin/reports/sales') return (ReadDomain.reports, const Duration(minutes: 2));
  if ((post && p == 'admin/customers/search') ||
      (get && RegExp(r'^admin/customers/[^/]+$').hasMatch(p))) {
    return (ReadDomain.crm, const Duration(minutes: 2));
  }
  if (post && (p == 'me/orders/purchased-products' ||
      RegExp(r'^admin/customers/[^/]+/(orders|skus)$').hasMatch(p) ||
      RegExp(r'^(me|admin)/orders/[^/]+/(audit|progress)$').hasMatch(p))) {
    return (ReadDomain.history, const Duration(minutes: 5));
  }
  if ((post && const {'me/orders/search','admin/orders/search'}.contains(p)) ||
      (get && RegExp(r'^(me|admin)/orders(/[^/]+)?$').hasMatch(p))) {
    final terminal = const {'COMPLETED','CANCELLED'}.contains(body?['status']);
    return terminal ? (ReadDomain.history, const Duration(minutes: 5))
        : (ReadDomain.orders, const Duration(seconds: 45));
  }
  return null;
}

Set<ReadDomain> _writeDomains(String path, String method, Map<String, Object?>? body) {
  if (method == 'GET' || _readPolicy(path, method, body) != null) return {};
  if (const ['/api/v1/admin/catalog/prices/import','/api/v1/admin/catalog/catalog/import'].contains(path) && body?['mode'] == 'preview') return {};
  if (path.startsWith('/api/v1/admin/catalog/')) {
    // Reports group and label historical sales using the current catalog.
    return {ReadDomain.groups, ReadDomain.products, ReadDomain.cart, ReadDomain.history, ReadDomain.reports};
  }
  if (path.startsWith('/api/v1/admin/customers/')) {
    return {ReadDomain.crm, ReadDomain.orders, ReadDomain.history, ReadDomain.reports};
  }
  if (path == '/api/v1/admin/staff/assign') {
    return {ReadDomain.crm, ReadDomain.orders, ReadDomain.history, ReadDomain.reports, ReadDomain.notifications};
  }
  if (path == '/api/v1/admin/settings/contact') return {ReadDomain.contact};
  if (path.startsWith('/api/v1/me/notifications/')) return {ReadDomain.notifications};
  if (path == '/api/v1/me/cart' || path.endsWith('/reorder')) return {ReadDomain.cart};
  if (path.startsWith('/api/v1/admin/orders/') || path == '/api/v1/me/cart/checkout') {
    return {ReadDomain.orders, ReadDomain.history, ReadDomain.cart, ReadDomain.crm,
      ReadDomain.reports, ReadDomain.notifications};
  }
  if (path.startsWith('/api/v1/me/profile') || path.startsWith('/api/v1/me/addresses') ||
      path.startsWith('/api/v1/me/invoice') || path.startsWith('/api/v1/me/address-locations')) {
    return {ReadDomain.profile, ReadDomain.cart};
  }
  return {};
}

/// Force a read from the server without changing the AuthApi contract or
/// invalidating the authentication session. Direct test clients remain usable.
void refreshReads(AuthApi api, Set<ReadDomain> domains) {
  if (api is SessionManager) api.invalidateReads(domains, notify: false);
}

Object? _canonicalJson(Object? value) {
  if (value is Map) {
    final keys = value.keys.cast<String>().toList()..sort();
    return {for (final k in keys) k: _canonicalJson(value[k])};
  }
  if (value is List) return value.map(_canonicalJson).toList();
  return value;
}

class _CachedRead {
  const _CachedRead(this.domain, this.expires, this.payload);
  final ReadDomain domain;
  final Duration expires;
  final String payload;
  AuthReply copy() => AuthReply(jsonDecode(payload) as Map<String, dynamic>);
}

class _ReadFlight {
  const _ReadFlight(this.domain, this.future);
  final ReadDomain domain;
  final Future<String> future;
}

/// Owned by one validated SessionManager (one account, role, app and login).
/// TTL uses monotonic time; cache stores JSON only, never response credentials.
class _SessionReadCache {
  _SessionReadCache(Duration Function()? now)
      : clock = now ?? (() { final watch = Stopwatch()..start(); return () => watch.elapsed; })();
  final Duration Function() clock;
  final revisions = <ReadDomain, int>{};
  final _expiryRevisions = <ReadDomain, int>{};
  final changes = StreamController<Set<ReadDomain>>.broadcast();
  final _entries = <String, _CachedRead>{};
  final _flights = <String, _ReadFlight>{};
  final _writes = <ReadDomain, Set<Completer<void>>>{};
  bool _cleared = false;
  bool hasWrites(ReadDomain domain) => _writes[domain]?.isNotEmpty ?? false;

  // Expire old filter/page keys once. A separate monotonic counter lets every
  // retained page notice that expiry even if another page pruned the key first.
  // Do not invalidate fresh entries or advance the mutation race fence.
  int expiryRevision(ReadDomain domain) {
    final now = clock();
    final before = _entries.length;
    _entries.removeWhere((_, entry) => entry.domain == domain && now >= entry.expires);
    if (_entries.length != before) {
      _expiryRevisions[domain] = (_expiryRevisions[domain] ?? 0) + 1;
    }
    return _expiryRevisions[domain] ?? 0;
  }

  void invalidate(Set<ReadDomain> domains, {bool notify = true}) {
    for (final domain in domains) {
      revisions[domain] = (revisions[domain] ?? 0) + 1;
    }
    _entries.removeWhere((_, entry) => domains.contains(entry.domain));
    _flights.removeWhere((_, entry) => domains.contains(entry.domain));
    if (notify && !_cleared && !changes.isClosed) changes.add(Set.unmodifiable(domains));
  }

  Completer<void> beginWrite(Set<ReadDomain> domains) {
    final done = Completer<void>();
    for (final domain in domains) {
      (_writes[domain] ??= {}).add(done);
    }
    invalidate(domains, notify: false);
    return done;
  }

  void endWrite(Set<ReadDomain> domains, Completer<void> done) {
    for (final domain in domains) {
      _writes[domain]?.remove(done);
    }
    invalidate(domains);
    done.complete();
  }

  void clear() {
    _cleared = true;
    invalidate(ReadDomain.values.toSet(), notify: false);
    _entries.clear();
    _flights.clear();
  }

  Future<AuthReply> liveRead(ReadDomain domain, Future<AuthReply> Function() send) async {
    for (var attempt = 0; attempt < 3; attempt++) {
      if (_cleared) throw const AuthFailure('session_changed');
      final writes = _writes[domain];
      if (writes != null && writes.isNotEmpty) {
        await Future.wait(writes.map((write) => write.future).toList());
        if (_cleared) throw const AuthFailure('session_changed');
        if (writes.isNotEmpty) continue;
      }
      final revision = revisions[domain] ?? 0;
      final reply = await send();
      if (_cleared) throw const AuthFailure('session_changed');
      if ((revisions[domain] ?? 0) == revision && !hasWrites(domain)) return reply;
    }
    throw const AuthFailure('data_changed');
  }

  Future<AuthReply> read(_ReadPolicy policy, String path, String method,
      Map<String, Object?>? body, Future<AuthReply> Function() send) async {
    final (domain, ttl) = policy;
    final key = jsonEncode([method, path, _canonicalJson(body)]);
    // Reads may wait for an already-dispatched mutation, but writes themselves
    // are never queued or replayed. Bound retries if invalidations keep racing.
    for (var attempt = 0; attempt < 3; attempt++) {
      if (_cleared) throw const AuthFailure('session_changed');
      final writes = _writes[domain];
      if (writes != null && writes.isNotEmpty) {
        await Future.wait(writes.map((write) => write.future).toList());
        if (_cleared) throw const AuthFailure('session_changed');
        if (writes.isNotEmpty) continue;
      }
      final revision = revisions[domain] ?? 0;
      expiryRevision(domain);
      final entry = _entries.remove(key);
      if (entry != null && clock() < entry.expires) {
        _entries[key] = entry;
        return entry.copy();
      }
      var flight = _flights[key];
      if (flight == null) {
        final future = () async {
          final reply = await send();
          return jsonEncode(reply.data);
        }();
        flight = _ReadFlight(domain, future);
        _flights[key] = flight;
      }
      try {
        final payload = await flight.future;
        if (_cleared) throw const AuthFailure('session_changed');
        if ((revisions[domain] ?? 0) != revision) continue;
        if (ttl > Duration.zero && key.length <= 8192 && payload.length <= 512 * 1024) {
          _entries[key] = _CachedRead(domain, clock() + ttl, payload);
          if (_entries.length > 64) _entries.remove(_entries.keys.first);
        }
        return AuthReply(jsonDecode(payload) as Map<String, dynamic>);
      } finally {
        if (identical(_flights[key], flight)) _flights.remove(key);
      }
    }
    throw const AuthFailure('data_changed');
  }
}
