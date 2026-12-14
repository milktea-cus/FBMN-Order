import 'dart:convert';
import 'auth_contract.dart';
import 'catalog_packs.dart';
import 'platform/offline_bridge_stub.dart'
    if (dart.library.js_interop) 'platform/offline_bridge_web.dart';

typedef OfflineRow = Map<String,dynamic>;

bool offlineUnavailable(Object error) => error is AuthFailure && !error.invalidSession &&
    (const {'unavailable','service_unavailable','not_configured'}.contains(error.code) ||
      error.status>=500 && error.status<600);
final _id=RegExp(r'^[A-Za-z0-9_-]{1,100}$');
bool _validId(Object? v)=>v is String&&_id.stringMatch(v)==v;
bool _text(Object? v,int max)=>v is String&&v.length<=max;
bool _price(Object? v)=>v==null||v is int&&v>=0&&v<=1000000000000;
const _priceFields=['priceVnd','minPriceVnd','maxPriceVnd','sellableMinPriceVnd','sellableMaxPriceVnd','unitPriceVnd','minUnitPriceVnd','maxUnitPriceVnd'];
OfflineRow _row(Object? v){
  if(v is! Map<String,dynamic>)throw const AuthFailure('invalid_response');
  return v;
}
List<OfflineRow> _rows(Object? v){
  if(v is! List||v.any((x)=>x is! Map<String,dynamic>))throw const AuthFailure('invalid_response');
  return v.cast<OfflineRow>();
}
Never _bad()=>throw const AuthFailure('invalid_response');

/// Project only the public, explicitly allowlisted fields.
List<OfflineRow> offlineGroups(Object? raw){
  final rows=_rows(raw);
  if(rows.length>300)_bad();
  return [for(final g in rows) _group(g)];
}
OfflineRow _group(OfflineRow g){
  if(!_validId(g['id'])||!_text(g['name'],120)||g['active']!=true||
      g['sortOrder'] is! int||(g['sortOrder'] as int)<0||(g['sortOrder'] as int)>100000){
    _bad();
  }
  if(g['line']!=null&&!const ['NOTEBOOK','STATIONERY'].contains(g['line']))_bad();
  if(g['code']!=null&&!_text(g['code'],32))_bad();
  return {for(final k in ['id','name','active','sortOrder']) k:g[k],
    for(final k in ['line','code'])if(g.containsKey(k))k:g[k],
    if(g.containsKey('iconKey'))'iconKey':validCatalogMediaKey(g['iconKey'])?g['iconKey']:null};
}
List<OfflineRow> offlineCatalog(Object? raw,{bool hidePrices=false}){
  final rows=_rows(raw);
  if(rows.length>5000)_bad();
  final seen=<String>{};
  return [for(final p in rows) _product(p,seen,hidePrices)];
}
OfflineRow _product(OfflineRow p,Set<String> seen,bool hidePrices){
  if(!_validId(p['id'])||!seen.add(p['id'] as String)||!_validId(p['groupId'])||
      !_text(p['groupName'],120)||!_text(p['sku'],512)||!_text(p['name'],160)||
      !_text(p['unit'],40)||p['active']!=true||p['groupActive']!=true||
      p['hasVariants'] is! bool||(p['imageKey']!=null&&!_text(p['imageKey'],256))||
      !_priceFields.every((key)=>_price(p[key]))){
    _bad();
  }
  if(p['productLine']!=null&&!const ['NOTEBOOK','STATIONERY'].contains(p['productLine']))_bad();
  if(p['groupCode']!=null&&!_text(p['groupCode'],32))_bad();
  for(final key in ['retailEnabled','retailOrderable','sellableAvailable','showUnitPrice']){if(p.containsKey(key)&&p[key] is! bool)_bad();}
  final variants=_rows(p['searchVariants']);
  if(variants.length>40||p['hasVariants']!=variants.isNotEmpty)_bad();
  final ids=<String>{},clean=<OfflineRow>[];
  for(final v in variants){
    if(!_validId(v['id'])||!ids.add(v['id'] as String)||!_text(v['sku'],512)||
        !_text(v['value1'],60)||(v['value2']!=null&&!_text(v['value2'],60))||
        v['active']!=true||!_price(v['priceVnd'])||!_price(v['unitPriceVnd'])){
      _bad();
    }
    if(v.containsKey('retailOrderable')&&v['retailOrderable'] is! bool)_bad();
    if(v['imageKey']!=null&&!_text(v['imageKey'],256))_bad();
    clean.add({for(final k in ['id','sku','value1','value2','active','priceVnd']) k:hidePrices&&k=='priceVnd'?null:v[k],
      if(v.containsKey('unitPriceVnd'))'unitPriceVnd':hidePrices?null:v['unitPriceVnd'],
      for(final k in ['retailOrderable','imageKey'])if(v.containsKey(k))k:v[k]});
  }
  final packs=catalogPackRows(p);
  return {
    if(packs.isNotEmpty)'packs':[for(final pack in packs) {...pack,if(hidePrices)'priceVnd':null}],
    for(final k in ['id','groupId','groupName','sku','name','unit','active','imageKey','priceVnd',
      'minPriceVnd','maxPriceVnd','hasVariants','groupActive','sellableMinPriceVnd','sellableMaxPriceVnd']) k:hidePrices&&_priceFields.contains(k)?null:p[k],
    for(final k in ['unitPriceVnd','minUnitPriceVnd','maxUnitPriceVnd'])if(p.containsKey(k))k:hidePrices?null:p[k],
    for(final k in ['productLine','groupCode','retailEnabled','retailOrderable','sellableAvailable','showUnitPrice'])if(p.containsKey(k))k:p[k],
    'searchVariants':clean,
  };
}
class OfflineSnapshot{
  const OfflineSnapshot(this.savedAt,this.rows);
  final int savedAt;
  final List<OfflineRow> rows;
  bool get fresh {
    final age=DateTime.now().millisecondsSinceEpoch-savedAt;
    return age>=0&&age<5*60*1000;
  }
}
class DraftSnapshot{
  const DraftSnapshot(this.version,this.items,{this.claimed=false});
  final String? version;
  final List<OfflineRow> items;
  final bool claimed;
  static const empty=DraftSnapshot(null,[]);
}
List<OfflineRow> _draftItems(Object? raw){
  final rows=_rows(raw),seen=<String>{};
  if(rows.length>40)throw const AuthFailure('cart_limit');
  return [for(final x in rows) _draftItem(x,seen)];
}
OfflineRow _draftItem(OfflineRow x,Set<String> seen){
  final q=x['quantity'];
  if(!_validId(x['productId'])||(x['variantId']!=null&&!_validId(x['variantId']))||
      !seen.add(jsonEncode([x['productId'],x['variantId']]))||q is! int||q<1||q>999||
      !_text(x['name'],160)||!_text(x['variantName'],180)){
    throw const AuthFailure('cart_limit');
  }
  return {for(final key in ['productId','variantId','quantity','name','variantName']) key:x[key]};
}
List<OfflineRow> draftLines(OfflineRow product,List<Map<String,Object?>> refs){
  final variants=product['hasVariants']==true?_rows(product['variants']):<OfflineRow>[];
  final result=<OfflineRow>[];
  final packs=catalogPackRows(product);
  for(final ref in refs){
    if(ref['productId']!=product['id']){
      OfflineRow? pack;
      for(final p in packs){if(p['productId']==ref['productId']){pack=p;break;}}
      if(pack==null||ref['variantId']!=null)_bad();
      result.add({'productId':pack['productId'],'variantId':null,'quantity':ref['quantity'],
        'name':product['name'],'variantName':'${pack['sku']} · ${pack['unit']}'});
      continue;
    }
    if((product['hasVariants']==true)!=(ref['variantId']!=null))_bad();
    OfflineRow? variant;
    for(final v in variants){if(v['id']==ref['variantId']){variant=v;break;}}
    if(ref['variantId']!=null&&variant==null)_bad();
    if(!catalogRetailOrderable(product,variant))throw const AuthFailure('product_unavailable',400);
    result.add({'productId':product['id'],'variantId':ref['variantId'],'quantity':ref['quantity'],
      'name':product['name'],'variantName':variant==null?'':[variant['value1'],variant['value2']]
        .whereType<String>().where((s)=>s.isNotEmpty).join(' / ')});
  }
  return _draftItems(result);
}
Future<OfflineRow> _bridge(String op,String scope,String key,[Object? value])async{
  try{return _row(jsonDecode(await offlineBridge(op,scope,key,value==null?null:jsonEncode(value))));}
  catch(_){return {'state':'disabled'};}
}
typedef OfflineOperation = Future<OfflineRow> Function(String op,String scope,String key,[Object? value]);

/// Produced only by SessionManager before invoking the draft PUT transport.
class DraftTransferNotDispatched extends AuthFailure {
  DraftTransferNotDispatched(AuthFailure error):super(error.code,error.status,error.renewedToken);
}

/// Local pre-dispatch rejection or exact HTTP 400 cart rejection proves no
/// cart write. Network errors, malformed replies and unknown outcomes do not.
bool draftTransferRejected(Object error)=>error is DraftTransferNotDispatched||
    (error is AuthFailure&&((error.status==400&&
      const {'cart_changed','product_unavailable','cart_limit'}.contains(error.code))||
      (error.status==403&&error.code=='price_approval_required')));

/// One already online-validated login. Storage is never an auth authority.
class CustomerOffline{
  CustomerOffline(this.scope,{OfflineOperation? operation}):_operation=operation??_bridge;
  final String scope;
  final OfflineOperation _operation;
  bool _closed=false,_memoryOnly=false;
  bool get memoryOnly=>_memoryOnly;
  final _ram=<String,OfflineSnapshot>{};
  DraftSnapshot _draft=DraftSnapshot.empty;
  int _draftAt=0,_version=0;
  Future<void> _tail=Future<void>.value();
  void close(){_closed=true;_ram.clear();_draft=DraftSnapshot.empty;}
  void _check(){if(_closed)throw const AuthFailure('session_changed');}
  Future<OfflineRow> _call(String op,String key,[Object? value,bool requireDurable=false])async{
    _check();
    // Once degraded, keep RAM isolated for the rest of this local scope;
    // never replay draft operations or silently switch to another snapshot.
    if(_memoryOnly){
      // Still honor an accessible tombstone after another tab logs out.
      final probe=await _operation('read',scope,key);
      _check();
      if(probe['state']=='blocked'){
        _ram.clear();_draft=DraftSnapshot.empty;
        throw const AuthFailure('session_changed');
      }
      if(requireDurable||probe['state']=='fence_unavailable'||
          (key=='draft'&&probe['state']!='ok')){
        throw const AuthFailure('storage');
      }
      return {'state':'disabled'};
    }
    final reply=await _operation(op,scope,key,value);
    if(_closed&&op=='draftClaim'&&reply['state']=='ok'){
      final claimed=_row(reply['value']);
      await _operation('draftFinish',scope,'draft',{'version':claimed['version']});
    }
    _check();
    if(reply['state']=='blocked'){
      _ram.clear();_draft=DraftSnapshot.empty;
      throw const AuthFailure('session_changed');
    }
    if(reply['state']=='fence_unavailable')throw const AuthFailure('storage');
    if(reply['state']=='disabled'){
      if(requireDurable||key=='draft')throw const AuthFailure('storage');
      _memoryOnly=true;
    }
    return reply;
  }
  OfflineSnapshot? _validRam(String key){
    final cached=_ram[key];
    final age=cached==null?-1:DateTime.now().millisecondsSinceEpoch-cached.savedAt;
    return age>=0&&age<86400000?cached:null;
  }
  Future<OfflineSnapshot?> readCatalog(String key)async{
    // Check durable scope/tombstone even on a RAM hit.
    final reply=await _call('read',key);
    final cached=_validRam(key);
    if(reply['state']!='ok'||reply['value']==null)return cached;
    final data=_row(reply['value']),at=data['savedAt'];
    if(at is! int)return cached;
    try{
      final rows=key=='groups'?offlineGroups(data['data']):offlineCatalog(data['data'],hidePrices:true);
      final age=DateTime.now().millisecondsSinceEpoch-at;
      if(age<0||age>=86400000)return cached;
      // A failed durable write may have left an older record. Keep the
      // newest valid snapshot, including a newer RAM-only refresh.
      if(cached!=null&&cached.savedAt>=at)return cached;
      return _ram[key]=OfflineSnapshot(at,rows);
    }on AuthFailure{return cached;}
  }
  Future<void> saveCatalog(String key,List<OfflineRow> rows)async{
    final clean=key=='groups'?offlineGroups(rows):offlineCatalog(rows,hidePrices:true);
    if(utf8.encode(jsonEncode(clean)).length>(key=='groups'?128*1024:4*1024*1024))return;
    final startedAt=DateTime.now().millisecondsSinceEpoch;
    final reply=await _call('write',key,clean);
    // The bridge returns the committed record's timestamp on success.
    // On quota/transaction failure retain a bounded RAM-only snapshot.
    final committedAt=reply['state']=='ok'?reply['value']:null;
    final at=committedAt is int?committedAt:startedAt;
    final current=_validRam(key);
    if(current==null||current.savedAt<=at)_ram[key]=OfflineSnapshot(at,clean);
  }
  DraftSnapshot _decodeDraft(Object? value){
    if(value==null)return DraftSnapshot.empty;
    final v=_row(value),version=v['version'];
    if(version is! String)throw const AuthFailure('storage');
    return DraftSnapshot(version,_draftItems(v['items']),claimed:v['claimed']==true);
  }
  DraftSnapshot _ramDraft(){
    final age=DateTime.now().millisecondsSinceEpoch-_draftAt;
    if(age<0||age>=7*86400000)_draft=DraftSnapshot.empty;
    return _draft;
  }
  Future<DraftSnapshot> readDraft({bool requireDurable=false})async{
    final reply=await _call('read','draft',null,requireDurable);
    if(reply['state']=='disabled')return _ramDraft();
    if(reply['state']!='ok')throw const AuthFailure('storage');
    final value=reply['value'];
    final snapshot=value==null?DraftSnapshot.empty:_decodeDraft(_row(value)['data']);
    _draft=snapshot;
    _draftAt=value==null?DateTime.now().millisecondsSinceEpoch:(_row(value)['savedAt'] as int);
    return snapshot;
  }
  Future<DraftSnapshot> _mutate(String op,Object value)async{
    var reply=await _call(op,'draft',value);
    if(reply['state']=='quota'){
      // Quota abort is atomic. Recover the last committed draft first; if it
      // cannot be read, fail rather than replay a possibly ambiguous write.
      final recovered=await readDraft(requireDurable:true);
      if(recovered.claimed)throw const AuthFailure('draft_claimed');
      _memoryOnly=true;
      reply={'state':'disabled'};
    }
    switch(reply['state']){
      case 'ok':
        _draft=_decodeDraft(reply['value']);
        _draftAt=DateTime.now().millisecondsSinceEpoch;
        return _draft;
      case 'limit':throw const AuthFailure('cart_limit');
      case 'conflict':throw const AuthFailure('data_changed');
      case 'claimed':throw const AuthFailure('draft_claimed');
      case 'disabled':
        final previous=_ramDraft();
        if(previous.claimed)throw const AuthFailure('draft_claimed');
        late List<OfflineRow> next;
        if(op=='draftAdd'){
          next=previous.items.map((x)=>Map<String,dynamic>.of(x)).toList();
          for(final item in _draftItems(value)){
            final i=next.indexWhere((x)=>x['productId']==item['productId']&&x['variantId']==item['variantId']);
            if(i<0){next.add(item);}else{next[i]['quantity']=(next[i]['quantity'] as int)+(item['quantity'] as int);}
          }
        }else{
          final body=_row(value);
          if(body['version']!=previous.version)throw const AuthFailure('data_changed');
          next=_draftItems(body['items']);
        }
        _draft=DraftSnapshot('ram-${++_version}',_draftItems(next));
        _draftAt=DateTime.now().millisecondsSinceEpoch;
        return _draft;
      default:throw const AuthFailure('storage');
    }
  }
  Future<DraftSnapshot> _queue(String op,Object value){
    final operation=_tail.then((_)=>_mutate(op,value));
    _tail=operation.then<void>((_) {},onError:(Object _,StackTrace _) {});
    return operation;
  }
  /// Claim a durable revision before dispatching any online mutation. RAM-only
  /// drafts remain editable but cannot prove exclusive ownership across tabs.
  Future<DraftSnapshot> claimDraft(DraftSnapshot expected){
    final operation=_tail.then((_)async{
      if(expected.claimed||expected.items.isEmpty)throw const AuthFailure('draft_claimed');
      final reply=await _call('draftClaim','draft',{'version':expected.version},true);
      if(reply['state']=='conflict')throw const AuthFailure('data_changed');
      if(reply['state']!='ok')throw const AuthFailure('storage');
      final claimed=_decodeDraft(reply['value']);
      if(!claimed.claimed)throw const AuthFailure('storage');
      _draft=claimed;
      _draftAt=DateTime.now().millisecondsSinceEpoch;
      return claimed;
    });
    _tail=operation.then<void>((_) {},onError:(Object _,StackTrace _) {});
    return operation;
  }

  /// Release the document's Web Lock even after its auth scope has closed.
  /// This changes no durable data and never retries the online PUT.
  Future<void> finishDraftTransfer(DraftSnapshot claimed)async{
    try{
      await _operation('draftFinish',scope,'draft',{'version':claimed.version});
    }catch(_){}
  }

  /// Discard only after no document holds the transfer lock; CAS still
  /// prevents deleting a replacement or a released draft.
  Future<void> discardClaimedDraft(DraftSnapshot expected){
    final operation=_tail.then((_)async{
      if(!expected.claimed)throw const AuthFailure('data_changed');
      final reply=await _call('draftDiscard','draft',{'version':expected.version},true);
      if(reply['state']=='in_flight')throw const AuthFailure('draft_in_flight');
      if(reply['state']=='conflict')throw const AuthFailure('data_changed');
      if(reply['state']!='ok')throw const AuthFailure('storage');
      _draft=DraftSnapshot.empty;
    });
    _tail=operation.then<void>((_) {},onError:(Object _,StackTrace _) {});
    return operation;
  }

  /// Release only an exact durable claimed revision after a proven non-commit.
  Future<DraftSnapshot> releaseDraft(DraftSnapshot expected){
    final operation=_tail.then((_)async{
      if(!expected.claimed)throw const AuthFailure('data_changed');
      final reply=await _call('draftRelease','draft',{'version':expected.version},true);
      if(reply['state']=='conflict')throw const AuthFailure('data_changed');
      if(reply['state']!='ok')throw const AuthFailure('storage');
      final released=_decodeDraft(reply['value']);
      if(released.claimed)throw const AuthFailure('storage');
      _draft=released;
      _draftAt=DateTime.now().millisecondsSinceEpoch;
      return released;
    });
    _tail=operation.then<void>((_) {},onError:(Object _,StackTrace _) {});
    return operation;
  }

  /// Cleanup after an acknowledged online transfer must never pretend that
  /// RAM-only deletion also removed a durable draft. False means explicitly
  /// unconfirmed persistent cleanup; conflicts/errors remain exceptions.
  Future<bool> clearTransferredDraft(DraftSnapshot expected){
    final operation=_tail.then((_)async{
      _check();
      if(_memoryOnly){
        if(_ramDraft().version!=expected.version)throw const AuthFailure('data_changed');
        _draft=DraftSnapshot.empty;
        return false;
      }
      final reply=await _call('draftClear','draft',{'version':expected.version});
      if(reply['state']=='conflict')throw const AuthFailure('data_changed');
      if(reply['state']!='ok')throw const AuthFailure('storage');
      _draft=DraftSnapshot.empty;
      return true;
    });
    _tail=operation.then<void>((_) {},onError:(Object _,StackTrace _) {});
    return operation;
  }

  Future<DraftSnapshot> addDraft(List<OfflineRow> items)=>_queue('draftAdd',_draftItems(items));
  Future<DraftSnapshot> replaceDraft(DraftSnapshot expected,List<OfflineRow> items)=>
    _queue('draftReplace',{'version':expected.version,'items':_draftItems(items)});
}
