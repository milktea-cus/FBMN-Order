import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/catalog_search.dart';

const handle='web.customer1.12345678-1234-4234-8234-123456789abc';
const variant={'id':'v1','sku':'DAU','value1':'Dâu','value2':'','active':true,'priceVnd':11000};
const product={'id':'p1','groupId':'g1','groupName':'Siro','sku':'P1','name':'Siro dâu','unit':'Chai',
  'active':true,'groupActive':true,'imageKey':null,'priceVnd':10000,'minPriceVnd':11000,
  'maxPriceVnd':11000,'sellableMinPriceVnd':11000,'sellableMaxPriceVnd':11000,
  'hasVariants':true,'searchVariants':[variant]};
const line={'productId':'p1','variantId':'v1','quantity':2,'name':'Siro dâu','variantName':'Dâu'};

void main(){
  test('offline category projection preserves a safe icon key, not arbitrary URLs',(){
    const group={'id':'g1','name':'Tập','active':true,'sortOrder':0,'line':'NOTEBOOK'};
    const key='12345678-1234-4123-8123-123456789abc.png';
    expect(offlineGroups([<String,dynamic>{...group,'iconKey':key}]).single['iconKey'],key);
    expect(offlineGroups([<String,dynamic>{...group,'iconKey':'https://other.example/x.png'}]).single['iconKey'],isNull);
    expect(offlineGroups([<String,dynamic>{...group}]).single.containsKey('iconKey'),isFalse);
  });
  test('offline catalog and draft preserve independent pack identity',(){
    final pack={'productId':'carton','baseVariantId':'v1','sku':'DAU-THUNG',
      'unit':'Thùng','unitsPerCarton':6,'priceVnd':60000};
    final projected=offlineCatalog([<String,dynamic>{...product,'packs':[pack]}]).single;
    expect((projected['packs'] as List).single,pack);
    final unpriced=offlineCatalog([<String,dynamic>{...product,'packs':[pack]}],hidePrices:true).single;
    for(final key in ['priceVnd','minPriceVnd','maxPriceVnd','sellableMinPriceVnd','sellableMaxPriceVnd']){
      expect(unpriced[key],isNull);
    }
    expect((unpriced['packs'] as List).single['priceVnd'],isNull);
    expect((unpriced['searchVariants'] as List).single['priceVnd'],isNull);
    final detail={...projected,'variants':projected['searchVariants']};
    final draft=draftLines(detail,[
      {'productId':'p1','variantId':'v1','quantity':2},
      {'productId':'carton','variantId':null,'quantity':3},
    ]);
    expect(draft[0],line);
    expect(draft[1],{'productId':'carton','variantId':null,'quantity':3,'name':'Siro dâu','variantName':'DAU-THUNG · Thùng'});
    expect(()=>draftLines(detail,[{'productId':'carton','variantId':'v1','quantity':1}]),throwsA(isA<AuthFailure>()));
    expect(()=>offlineCatalog([<String,dynamic>{...product,'packs':[{...pack,'priceVnd':0}]}]),throwsA(isA<AuthFailure>()));
  });
  test('offline stationery box preserves identity, price visibility and draft quantity',(){
    final box={'productId':'box','baseVariantId':'v1','sku':'DAU-HOP',
      'unit':'Hộp','unitsPerCarton':12,'priceVnd':120000};
    final input=<String,dynamic>{...product,'productLine':'STATIONERY','packs':[box]};
    final projected=offlineCatalog([input]).single;
    expect((projected['packs'] as List).single,box);
    final hidden=offlineCatalog([input],hidePrices:true).single;
    expect((hidden['packs'] as List).single['priceVnd'],isNull);
    final detail={...projected,'variants':projected['searchVariants']};
    expect(draftLines(detail,[{'productId':'box','variantId':null,'quantity':2}]).single,
      {'productId':'box','variantId':null,'quantity':2,'name':'Siro dâu','variantName':'DAU-HOP · Hộp'});
    expect(()=>offlineCatalog([{...input,'productLine':'NOTEBOOK'}]),throwsA(isA<AuthFailure>()));
  });
  test('offline catalog hides reference unit prices as well as sale prices',(){
    final book=<String,dynamic>{...product,'showUnitPrice':true,'unitPriceVnd':9800,
      'minUnitPriceVnd':9800,'maxUnitPriceVnd':10500,
      'searchVariants':[<String,dynamic>{...variant,'unitPriceVnd':9800}]};
    final priced=offlineCatalog([book]).single;
    expect(priced['minUnitPriceVnd'],9800);
    expect(priced['maxUnitPriceVnd'],10500);
    expect((priced['searchVariants'] as List).single['unitPriceVnd'],9800);
    final unpriced=offlineCatalog([book],hidePrices:true).single;
    for(final key in ['unitPriceVnd','minUnitPriceVnd','maxUnitPriceVnd']){
      expect(unpriced[key],isNull);
    }
    expect((unpriced['searchVariants'] as List).single['unitPriceVnd'],isNull);
  });
  test('catalog projection strips unrelated fields and retains real variant ID',(){
    final rows=offlineCatalog([<String,dynamic>{...product,'email':'hidden','token':'fixture',
      'searchVariants':[<String,dynamic>{...variant,'secret':'hidden'}]}]);
    expect(rows.single.containsKey('email'),isFalse);
    expect(rows.single.containsKey('token'),isFalse);
    expect((rows.single['searchVariants'] as List).single['id'],'v1');
    expect((rows.single['searchVariants'] as List).single.containsKey('secret'),isFalse);
    final result=filterCatalogIndex(rows,query:'siro dau',offset:0);
    expect((result.data['products'] as List).single['id'],'p1');
    expect(()=>offlineCatalog([<String,dynamic>{...product,'active':false}]),throwsA(isA<AuthFailure>()));
  });
  test('draft projects identity/quantity only, rejects a foreign variant',(){
    final detail=<String,dynamic>{...product,'variants':[variant]};
    final items=draftLines(detail,[{'productId':'p1','variantId':'v1','quantity':2,'priceVnd':123}]);
    expect(items,[line]);
    expect(()=>draftLines(detail,[{'productId':'p1','variantId':'wrong','quantity':1}]),throwsA(isA<AuthFailure>()));
  });
  test('native stub allows RAM catalog but not drafts without a durable scope probe',()async{
    final store=CustomerOffline(handle);
    await expectLater(store.addDraft([Map<String,dynamic>.of(line)]),throwsA(isA<AuthFailure>()));
    await store.saveCatalog('catalog',offlineCatalog([product]));
    expect(store.memoryOnly,isTrue);
    expect((await store.readCatalog('catalog'))!.rows.single['id'],'p1');
    expect((await store.readCatalog('catalog'))!.rows.single['priceVnd'],isNull);
    await expectLater(store.readDraft(),throwsA(isA<AuthFailure>()));
    store.close();
    await expectLater(store.readCatalog('catalog'),throwsA(isA<AuthFailure>()));
  });

  test('a quota failure cannot replace the refreshed RAM catalog with stale IndexedDB',()async{
    final oldAt=DateTime.now().millisecondsSinceEpoch-60000;
    final old=<String,dynamic>{...product,'name':'Siro cũ'};
    final refreshed=<String,dynamic>{...product,'name':'Siro mới'};
    final store=CustomerOffline(handle,operation:(op,scope,key,[value])async{
      expect(key,'catalog');
      if(op=='write'){
        expect((value as List).single['name'],'Siro mới');
        return {'state':'quota'};
      }
      expect(op,'read');
      return {'state':'ok','value':{'savedAt':oldAt,'data':[old]}};
    });
    expect((await store.readCatalog('catalog'))!.rows.single['name'],'Siro cũ');
    await store.saveCatalog('catalog',offlineCatalog([refreshed]));
    final snapshot=(await store.readCatalog('catalog'))!;
    expect(snapshot.rows.single['name'],'Siro mới');
    expect(snapshot.savedAt,greaterThan(oldAt));
    final result=filterCatalogIndex(snapshot.rows,query:'siro moi',offset:0);
    expect((result.data['products'] as List).single['id'],'p1');
    expect((filterCatalogIndex(snapshot.rows,query:'siro cu',offset:0).data['products'] as List),isEmpty);
    expect(store.memoryOnly,isFalse);
  });

  test('quota recovery requires a successful durable read, not a stale RAM view',()async{
    final calls=<String>[];
    final store=CustomerOffline(handle,operation:(op,scope,key,[value])async{
      calls.add(op);
      return {'state':op=='draftAdd'?'quota':'disabled'};
    });
    await expectLater(store.addDraft([Map<String,dynamic>.of(line)]),throwsA(isA<AuthFailure>()));
    expect(calls,['draftAdd','read']);
    expect(store.memoryOnly,isFalse);
  });

  test('quota-degraded RAM draft needs a durable probe and cannot transfer',()async{
    var probeAvailable=true;
    final store=CustomerOffline(handle,operation:(op,scope,key,[value])async{
      if(op=='draftAdd')return {'state':'quota'};
      expect(op,'read');
      return {'state':probeAvailable?'ok':'disabled','value':null};
    });
    final first=await store.addDraft([Map<String,dynamic>.of(line)]);
    expect(store.memoryOnly,isTrue);
    final second=await store.addDraft([Map<String,dynamic>.of(line)]);
    expect(second.items.single['quantity'],4);
    await expectLater(store.replaceDraft(first,[]),throwsA(isA<AuthFailure>()));
    await expectLater(store.addDraft([<String,dynamic>{...line,'quantity':999}]),throwsA(isA<AuthFailure>()));
    await expectLater(store.claimDraft(second),throwsA(isA<AuthFailure>()));
    expect((await store.readDraft()).items,second.items);
    probeAvailable=false;
    await expectLater(store.readDraft(),throwsA(isA<AuthFailure>()));
    await expectLater(store.addDraft([Map<String,dynamic>.of(line)]),throwsA(isA<AuthFailure>()));
  });

  test('a persisted claim locks the revision and cannot be sent again',()async{
    var claimed=false;
    final store=CustomerOffline(handle,operation:(op,scope,key,[value])async{
      if(op=='read'){
        return {'state':'ok','value':{'savedAt':DateTime.now().millisecondsSinceEpoch,
          'data':{'version':claimed?'claimed':'pending','items':[line],'claimed':claimed}}};
      }
      if(op=='draftClaim'){
        expect(value,{'version':'pending'});
        if(claimed)return {'state':'conflict'};
        claimed=true;
        return {'state':'ok','value':{'version':'claimed','items':[line],'claimed':true}};
      }
      throw StateError('Unexpected operation');
    });
    final pending=await store.readDraft();
    final claimedDraft=await store.claimDraft(pending);
    expect(claimedDraft.claimed,isTrue);
    expect(claimedDraft.version,'claimed');
    await expectLater(store.claimDraft(pending),throwsA(isA<AuthFailure>()));
    await expectLater(store.claimDraft(claimedDraft),throwsA(isA<AuthFailure>()));
  });

  test('release only a definitively rejected transfer, preserving items',()async{
    expect(draftTransferRejected(const AuthFailure('cart_changed',400)),isTrue);
    expect(draftTransferRejected(const AuthFailure('product_unavailable',400)),isTrue);
    expect(draftTransferRejected(const AuthFailure('cart_limit',400)),isTrue);
    expect(draftTransferRejected(const AuthFailure('cart_limit',503)),isFalse);
    expect(draftTransferRejected(const AuthFailure('cart_changed',503)),isFalse);
    expect(draftTransferRejected(const AuthFailure('unavailable',503)),isFalse);
    expect(draftTransferRejected(const AuthFailure('invalid_response')),isFalse);
    final items=[Map<String,dynamic>.of(line)];
    final calls=<String>[];
    final store=CustomerOffline(handle,operation:(op,scope,key,[value])async{
      calls.add(op);
      expect(op,'draftRelease');
      if((value as Map)['version']!='claimed')return {'state':'conflict'};
      return {'state':'ok','value':{'version':'editable','items':items,'claimed':false}};
    });
    await expectLater(store.releaseDraft(DraftSnapshot('stale',items,claimed:true)),throwsA(isA<AuthFailure>()));
    final released=await store.releaseDraft(DraftSnapshot('claimed',items,claimed:true));
    expect(released.claimed,isFalse);
    expect(released.version,'editable');
    expect(released.items,items);
    await expectLater(store.releaseDraft(released),throwsA(isA<AuthFailure>()));
    expect(calls,['draftRelease','draftRelease']);
  });

  test('discard requires the exact claim and no live transfer lock',()async{
    final items=[Map<String,dynamic>.of(line)];
    final claimed=DraftSnapshot('claimed',items,claimed:true);
    var inFlight=true;
    final calls=<String>[];
    final store=CustomerOffline(handle,operation:(op,scope,key,[value])async{
      calls.add(op);
      expect(value,{'version':'claimed'});
      if(op=='draftFinish'){
        inFlight=false;
        return {'state':'ok'};
      }
      expect(op,'draftDiscard');
      return {'state':inFlight?'in_flight':'ok'};
    });
    await expectLater(store.discardClaimedDraft(claimed),throwsA(isA<AuthFailure>().having((e)=>e.code,'code','draft_in_flight')));
    await store.finishDraftTransfer(claimed);
    await store.discardClaimedDraft(claimed);
    expect(calls,['draftDiscard','draftFinish','draftDiscard']);
  });

  test('post-transfer cleanup cannot fall back to RAM on durable failure',()async{
    var failClear=true;
    final calls=<String>[];
    final store=CustomerOffline(handle,operation:(op,scope,key,[value])async{
      calls.add(op);
      if(op=='read'){
        return {'state':'ok','value':{
          'savedAt':DateTime.now().millisecondsSinceEpoch,'data':{'version':'persisted','items':[line]}}};
      }
      if(op=='draftClear'){
        expect(value,{'version':'persisted'});
        return {'state':failClear?'error':'ok'};
      }
      throw StateError('Unexpected mutation');
    });
    final selected=await store.readDraft();
    await expectLater(store.clearTransferredDraft(selected),throwsA(isA<AuthFailure>()));
    expect(store.memoryOnly,isFalse);
    expect(calls,['read','draftClear']);
    failClear=false;
    expect(await store.clearTransferredDraft(selected),isTrue);
    expect(calls,['read','draftClear','draftClear']);
  });
}
