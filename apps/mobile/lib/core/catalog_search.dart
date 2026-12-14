import 'dart:async';
import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'catalog_packs.dart';

typedef CatalogSearchCall = Future<AuthReply> Function(String path,
    {String method, Map<String, Object?>? body});
typedef SearchProduct = Map<String, dynamic>;
typedef CatalogIndexSnapshot = (List<SearchProduct>, int?);

/// NPP-style folded, token-AND search on a single product/variant identity.
/// Dart has no built-in Unicode NFD; explicitly fold Vietnamese precomposed
/// letters and remove combining accents (also handles decomposed input).
const _accentGroups = {
  'a': 'àáạảãâầấậẩẫăằắặẳẵ',
  'e': 'èéẹẻẽêềếệểễ',
  'i': 'ìíịỉĩ',
  'o': 'òóọỏõôồốộổỗơờớợởỡ',
  'u': 'ùúụủũưừứựửữ',
  'y': 'ỳýỵỷỹ',
  'd': 'đ',
};
final _accentMap = {
  for (final entry in _accentGroups.entries)
    for (final rune in entry.value.runes) String.fromCharCode(rune): entry.key,
};
final _accentPattern = RegExp('[${_accentMap.keys.join()}]');
final _combiningMarks = RegExp(r'[\u0300-\u036f]');
final _whitespace = RegExp(r'\s+');

String foldCatalogText(Object? value) =>
  (value?.toString() ?? '').toLowerCase()
    .replaceAllMapped(_accentPattern, (m) => _accentMap[m.group(0)]!)
    .replaceAll(_combiningMarks, '').replaceAll(_whitespace, ' ').trim();

String _id(Object? raw) {
  if (raw is! String || !RegExp(r'^[A-Za-z0-9_-]{1,100}$').hasMatch(raw)) {
    throw const AuthFailure('invalid_response');
  }
  return raw;
}

List<SearchProduct> _rows(Object? raw) {
  if (raw is! List || raw.any((v) => v is! Map<String,dynamic>)) {
    throw const AuthFailure('invalid_response');
  }
  return raw.cast<SearchProduct>();
}

bool _internalSku(Object? raw) => RegExp(r'^TD-FAM-[A-F0-9]{12}$').hasMatch(raw?.toString() ?? '');

/// Match all tokens in the base fields plus *one* real variant. Do not
/// accidentally match tokens across two mutually exclusive flavors.
(int, String?, int?)? _rank(SearchProduct p, String term, List<String> tokens,
    {required bool sellableOnly,required bool groupPacks}) {
  final name = foldCatalogText(p['name']);
  final sku = foldCatalogText(p['sku']);
  final base = [name, sku, foldCatalogText(p['unit']), foldCatalogText(p['groupName']),foldCatalogText(p['groupCode'])];
  final selling=sellableOnly||groupPacks;
  final packs=groupPacks?catalogPackRows(p):<Map<String,dynamic>>[];
  final variants = _rows(p['searchVariants']).where((v) => !selling || (v['active']==true &&
    (catalogRetailOrderable(p,v)||packs.any((pack)=>pack['baseVariantId']==v['id']))));
  bool matches(List<String> fields) => tokens.every((t) => fields.any((f) => f.contains(t)));
  (int, String?, int?)? best;
  if (matches(base)) {
    best = (sku == term ? 1 : name == term ? 2 : name.startsWith(term) ? 4 : 6, null, null);
  }
  for (final v in variants) {
    final code = foldCatalogText(v['sku']);
    final label = foldCatalogText([v['value1'], v['value2']].whereType<String>().join(' '));
    if (!matches([...base, code, label])) continue;
    final rank = code == term ? 0 : label == term ? 3 : label.startsWith(term) ? 5 : 6;
    if (best == null || rank < best.$1) {
      best = (rank, v['sku'] as String, !selling||catalogRetailOrderable(p,v)?v['priceVnd'] as int?:null);
    } else if (rank == best.$1 && best.$2 != null && best.$2 != v['sku']) {
      // Equal-quality matches are still grouped; never suggest an arbitrary flavor.
      best = (rank, null, null);
    }
  }
  if(groupPacks){
    for(final pck in packs){
      final variantId=pck['baseVariantId'];
      SearchProduct? linked;
      for(final v in variants){if(v['id']==variantId){linked=v;break;}}
      if(variantId!=null&&linked==null)continue;
      final code=foldCatalogText(pck['sku']);
      final label=foldCatalogText([linked?['value1'],linked?['value2']].whereType<String>().join(' '));
      if(!matches([...base,code,foldCatalogText(pck['unit']),label,foldCatalogText(linked?['sku'])]))continue;
      final rank=code==term?0:6;
      if(best==null||rank<best.$1){best=(rank,pck['sku'] as String,null);}
      else if(rank==best.$1&&best.$2!=null&&best.$2!=pck['sku']){best=(rank,null,null);}
    }
  }
  return best;
}

/// Pure local filtering and stable paging; summaries are display only.
/// Customer role eligibility is enforced on the server before sending rows;
/// direct sales additionally excludes disabled groups/products/variants.
AuthReply filterCatalogIndex(List<SearchProduct> index, {required String query,
    String? groupId, String? productLine, required int offset, bool sellableOnly = false,bool groupPacks=true}) {
  final term = foldCatalogText(query);
  final tokens = term.isEmpty ? <String>[] : term.split(' ');
  final matches = <(SearchProduct, int)>[];
  for (final p in index) {
    if (groupId != null && p['groupId'] != groupId) continue;
    if (productLine != null && p['productLine'] != productLine) continue;
    if ((sellableOnly||groupPacks)&&p['sellableAvailable']==false)continue;
    if (groupPacks&&p['packBaseProductId']!=null)continue;
    final variants = _rows(p['searchVariants']);
    if (sellableOnly && (p['active'] != true || p['groupActive'] != true ||
        (p['hasVariants'] == true && !variants.any((v) => v['active'] == true)))) {
      continue;
    }
    final match = term.isEmpty ? (6, null as String?, null as int?) : _rank(p, term, tokens, sellableOnly: sellableOnly,groupPacks:groupPacks);
    if (match == null) continue;
    final summary = <String,dynamic>{...p}..remove('searchVariants');
    if (match.$2 != null) {
      summary['matchedSku'] = match.$2;
      if (match.$3 != null) summary['matchedPriceVnd'] = match.$3;
    }
    if (sellableOnly) {
      summary['minPriceVnd'] = p['sellableMinPriceVnd'];
      summary['maxPriceVnd'] = p['sellableMaxPriceVnd'];
    }
    matches.add((summary, match.$1));
  }
  matches.sort((a,b) {
    final rank = a.$2.compareTo(b.$2);
    if (rank != 0) return rank;
    final name = foldCatalogText(a.$1['name']).compareTo(foldCatalogText(b.$1['name']));
    return name != 0 ? name : _id(a.$1['id']).compareTo(_id(b.$1['id']));
  });
  final page = matches.skip(offset).take(30).map((v) => v.$1).toList();
  return AuthReply({'products':page, 'nextOffset':offset+page.length < matches.length ? offset+page.length : null});
}

/// Superseding a query stops its UI wait, not the shared index download.
class CatalogSearchSuperseded implements Exception {
  const CatalogSearchSuperseded();
}

class CatalogReadRequest {
  final _cancelled = Completer<void>();
  void cancel() { if (!_cancelled.isCompleted) _cancelled.complete(); }
  void check() { if (_cancelled.isCompleted) throw const CatalogSearchSuperseded(); }

  Future<T> waitFor<T>(Future<T> work) async {
    final result = await Future.any<T>([
      work,
      _cancelled.future.then<T>((_) => throw const CatalogSearchSuperseded()),
    ]);
    check();
    return result;
  }
}

Future<T> _waitFor<T>(Future<T> work, CatalogReadRequest? request) =>
  request == null ? work : request.waitFor(work);

/// Coalesce the full cursor walk across overlapping logical searches in one
/// mounted picker. Completed pages still use the session's bounded TTL cache;
/// each logical search separately pins its snapshot for stable pagination.
class CatalogIndexFlight {
  Future<CatalogIndexSnapshot>? _flight;
  int? _revision;
  bool _forced = false;
  bool _closed = false;

  void close() { _closed = true; }
  void _checkOpen() { if (_closed) throw const CatalogSearchSuperseded(); }

  Future<CatalogIndexSnapshot> load(int? revision,
      Future<CatalogIndexSnapshot> Function() fetch,{bool forceNetwork=false}) {
    _checkOpen();
    final existing = _flight;
    // Ordinary searches may share an already-forced load. A forced refresh
    // must never join an ordinary flight that can return a cached snapshot.
    if (existing != null && _revision == revision && (!forceNetwork || _forced)) return existing;
    final pending = fetch();
    _revision = revision;
    _forced = forceNetwork;
    _flight = pending;
    void clear() { if (identical(_flight, pending)) _flight = null; }
    // Also observe errors when every waiting query has been superseded.
    unawaited(pending.then<void>((_) => clear(),
      onError: (Object error, StackTrace stack) => clear()));
    return pending;
  }
}

/// A bounded cursor index shared by the existing SessionManager RAM cache.
/// Every page still passes its credential/mutation barrier. No persistent
/// catalog or price authority is introduced on the client.
class CatalogSearch {
  CatalogSearch(this.api, this.call, {required this.token,
      bool startWithServer = false, CatalogIndexFlight? indexFlight, this.forceNetwork=false,
      this.allowOffline=false})
      : _serverFallback = startWithServer,
        _indexFlight = indexFlight ?? CatalogIndexFlight();
  final AuthApi api;
  final CatalogSearchCall call;
  final String token;
  final CatalogIndexFlight _indexFlight;
  final bool forceNetwork, allowOffline;
  Future<CatalogIndexSnapshot>? _pending;
  int? _snapshotRevision;
  bool _serverFallback;
  bool _oldServer = false;
  bool get usingServerFallback => _serverFallback;
  CustomerOffline? get _offline => allowOffline ? _manager?.offline : null;
  List<SearchProduct>? _localIndex;
  int? _indexDeadline;
  bool get _expired=>_indexDeadline!=null&&DateTime.now().millisecondsSinceEpoch>=_indexDeadline!;
  SearchProduct? localProduct(String id) {
    final rows=_localIndex;
    if(rows==null||_expired)return null;
    for(final p in rows){
      if(p['id']==id){
        final clean=offlineCatalog([p],hidePrices:true).single;
        return {...clean,'variants':clean['searchVariants'],'offlinePriceHidden':true};
      }
    }
    return null;
  }
  SessionManager? get _manager => api is SessionManager ? api as SessionManager : null;

  Future<void> _checkSession() async {
    final manager = _manager;
    if (manager == null) return;
    await manager.credential(token);
    if (manager.invalidated) throw const AuthFailure('session_changed');
  }

  bool _canFallback(AuthFailure e) => !e.invalidSession && e.status != 401 && e.status != 403 &&
    !const {'session_changed','session_check','data_changed','forbidden','wrong_role'}.contains(e.code) &&
    (const {'catalog_search_limit','invalid_response','unavailable','service_unavailable',
      'not_found','method_not_allowed'}.contains(e.code) ||
      e.status == 404 || e.status == 405 || e.status == 413 ||
      (e.status >= 500 && e.status < 600));

  Future<AuthReply> _serverPage(String query, String? groupId, int offset,
      bool sellableOnly, CatalogReadRequest? request,{String? productLine}) async {
    request?.check();
    final body = <String,Object?>{'query':query,'groupId':groupId,'offset':offset,'productLine':?productLine};
    if (!sellableOnly) return call('products/search',method:'POST',body:body);
    // New servers filter sellable products/variants before pagination. On an
    // older server, retain the original request contract. Do not infer group
    // eligibility from a capped optional list; defer unknown eligibility to
    // product detail and the authoritative order validation.
    if (!_oldServer) {
      try {
        return await call('products/search',method:'POST',body:{...body,'sellableOnly':true});
      } on AuthFailure catch (e) {
        if (e.status != 400 || e.code != 'unknown_field') rethrow;
        request?.check();
        _oldServer = true;
      }
    }
    request?.check();
    final reply = await call('products/search',method:'POST',body:body);
    final products = _rows(reply.data['products']).where((p) =>
      p['active']==true && p['groupActive']!=false).map((p) =>
        <String,dynamic>{...p, if(p['hasVariants']==true) 'legacyVariantPriceUnknown':true}).toList();
    return AuthReply({...reply.data,'products':products});
  }

  Future<List<SearchProduct>> _loadNetwork() async {
    final manager = api is SessionManager ? api as SessionManager : null;
    final revision = manager?.readRevision(ReadDomain.products);
    final entries = <SearchProduct>[], seen = <String>{};
    String? cursor;
    for (var page = 0; page < 80; page++) {
      _indexFlight._checkOpen();
      final reply = await call('search-index', method:'POST', body:{'cursor':cursor});
      _indexFlight._checkOpen();
      final products = _rows(reply.data['products']);
      if (products.length > 100) throw const AuthFailure('invalid_response');
      for (final product in products) {
        final id = _id(product['id']);
        _id(product['groupId']);
        if (!seen.add(id) || (cursor != null && id.compareTo(cursor) <= 0) ||
            product['name'] is! String || product['sku'] is! String ||
            product['unit'] is! String || product['groupActive'] is! bool ||
            product['active'] is! bool || product['hasVariants'] is! bool) {
          throw const AuthFailure('invalid_response');
        }
        final variants = _rows(product['searchVariants']);
        if (variants.length > 40 || variants.any((v) => v['sku'] is! String ||
            v['value1'] is! String || (v['value2'] != null && v['value2'] is! String) || v['active'] is! bool ||
            (v['priceVnd'] != null && (v['priceVnd'] is! int || (v['priceVnd'] as int) < 0)))) {
          throw const AuthFailure('invalid_response');
        }
        catalogPackRows(product);
        if(product['packBaseProductId']!=null)_id(product['packBaseProductId']);
        entries.add(product);
      }
      if (manager != null && (manager.invalidated || manager.readRevision(ReadDomain.products) != revision)) {
        throw const AuthFailure('data_changed');
      }
      if (entries.length > 5000) throw const AuthFailure('catalog_search_limit');
      final next = reply.data['nextCursor'];
      if (next == null) return entries;
      if (products.isEmpty || _id(next) != _id(products.last['id']) || next == cursor) {
        throw const AuthFailure('invalid_response');
      }
      cursor = next as String;
    }
    throw const AuthFailure('catalog_search_limit');
  }

  Future<CatalogIndexSnapshot> _load() async {
    final offline=_offline;
    if(offline==null)return (await _loadNetwork(),null);
    final snapshot=await offline.readCatalog('catalog');
    // Durable snapshots contain no prices; use them only when offline.
    try {
      final rows=offlineCatalog(await _loadNetwork());
      await offline.saveCatalog('catalog',rows);
      return (rows,DateTime.now().millisecondsSinceEpoch+86400000);
    } catch(error) {
      // Never mask a session/permission failure or splice partial pages.
      if(snapshot!=null&&offlineUnavailable(error)&&DateTime.now().millisecondsSinceEpoch<snapshot.savedAt+86400000){
        return ([for(final p in snapshot.rows) {...p,'offlinePriceHidden':true}],snapshot.savedAt+86400000);
      }
      rethrow;
    }
  }

  Future<AuthReply> page({required String query, String? groupId,
      required int offset, bool sellableOnly = false,String? productLine,
      CatalogReadRequest? request}) async {
    request?.check();
    if ((_offline==null && query.trim().isEmpty) || _serverFallback) {
      return _waitFor(_serverPage(query,groupId,offset,sellableOnly,request,productLine:productLine),request);
    }
    await _waitFor(_checkSession(),request);
    final manager = _manager;
    final revision = manager?.readRevision(ReadDomain.products);
    // Pin this logical search's index across all its result pages, even if
    // individual session cache entries expire. A local mutation invalidates
    // the whole result window rather than mixing offsets with a new snapshot.
    if (_pending != null && (_snapshotRevision != revision || _expired)) {
      throw const AuthFailure('data_changed');
    }
    _snapshotRevision = revision;
    final pending = _pending ??= _indexFlight.load(revision,_load,forceNetwork:forceNetwork);
    late final CatalogIndexSnapshot snapshot;
    try {
      snapshot = await _waitFor(pending,request);
    } on CatalogSearchSuperseded {
      rethrow;
    } catch (error) {
      if (identical(_pending,pending)) {
        _pending = null;
        _snapshotRevision = null;
      }
      // Switch modes only at the start of a logical search. Never append
      // a server offset page to locally ranked results, or mask auth errors.
      if (error is AuthFailure && offset == 0 && _canFallback(error)) {
        request?.check();
        final reply = await _waitFor(
          _serverPage(query,groupId,offset,sellableOnly,request,productLine:productLine),request);
        _serverFallback = true;
        return reply;
      }
      rethrow;
    }
    await _waitFor(_checkSession(),request);
    request?.check();
    if (manager?.readRevision(ReadDomain.products) != revision) {
      throw const AuthFailure('data_changed');
    }
    final (index,deadline)=snapshot;
    _indexDeadline=deadline;
    if(_expired)throw const AuthFailure('data_changed');
    _localIndex=index;
    return filterCatalogIndex(index, query:query,groupId:groupId,productLine:productLine,offset:offset,sellableOnly:sellableOnly,groupPacks:allowOffline||sellableOnly);
  }
}

String quickSkuLabel(SearchProduct product) {
  final matched = product['matchedSku'];
  if (matched is String && matched.isNotEmpty && !_internalSku(matched)) return matched;
  final sku = product['sku'];
  return _internalSku(sku) ? '' : sku?.toString() ?? '';
}

/// Search field with an inline clear button, no second full-width action row.
class CatalogSearchField extends StatelessWidget {
  const CatalogSearchField({super.key, required this.controller, required this.enabled,
    required this.onChanged, required this.onSubmit,this.compact=false});
  final TextEditingController controller;
  final bool enabled;
  final ValueChanged<String> onChanged;
  final VoidCallback onSubmit;
  final bool compact;
  @override
  Widget build(BuildContext context) => TextField(
    controller: controller, enabled:enabled, maxLength:100,
    textInputAction:TextInputAction.search, onChanged:onChanged,
    onSubmitted:(_) => onSubmit(),
    decoration: InputDecoration(labelText:compact?'Tìm SP':'Tìm sản phẩm / SKU',
      hintText:compact?null:'Tên, mã, hương vị',
      isDense:compact?true:null,contentPadding:compact?const EdgeInsets.symmetric(horizontal:10,vertical:14):null,
      counterText:'', prefixIcon:compact?null:const Icon(Icons.search), border:const OutlineInputBorder(),
      suffixIcon:controller.text.isEmpty ? null : IconButton(tooltip:'Xóa tìm kiếm',
        onPressed:enabled ? () { controller.clear(); onChanged(''); onSubmit(); } : null,
        icon:const Icon(Icons.close))),
  );
}

/// Mobile adaptation of NPP's category filter: one independently scrollable
/// horizontal row. No brand field is invented on Tân Đô.
class CatalogCategoryChips extends StatelessWidget {
  const CatalogCategoryChips({super.key, required this.groups, required this.selected,
    required this.onChanged});
  final List<SearchProduct> groups;
  final String? selected;
  final ValueChanged<String?>? onChanged;
  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    scrollDirection:Axis.horizontal, child:Row(children:[
      Padding(padding:const EdgeInsets.only(right:6),child:ChoiceChip(
        label:const Text('Tất cả'), selected:selected==null,
        onSelected:onChanged==null?null:(_) => onChanged!(null))),
      for (final g in groups) Padding(padding:const EdgeInsets.only(right:6),
        child:ChoiceChip(label:Text(g['name'] as String), selected:selected==g['id'],
          onSelected:onChanged==null?null:(_) => onChanged!(_id(g['id'])))),
    ]),
  );
}
