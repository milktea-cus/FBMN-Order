import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/catalog_search.dart';
import 'package:tando/core/auth_api.dart';

class SearchFixture implements AuthApi {
  late Future<AuthReply> Function(String,Map<String,Object?>?) respond;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token}) =>
    respond(path,body);
}

Map<String,dynamic> product(String id,String name,String sku,{
  String group='g1',bool active=true,bool groupActive=true,List<Map<String,dynamic>> variants=const []})=> {
    'id':id,'name':name,'sku':sku,'unit':'Chai','groupId':group,'groupName':'Siro',
    'active':active,'groupActive':groupActive,'hasVariants':variants.isNotEmpty,
    'minPriceVnd':12000,'maxPriceVnd':50000,'sellableMinPriceVnd':12000,
    'sellableMaxPriceVnd':12000,'searchVariants':variants,
};
Map<String,dynamic> variant(String sku,String name,{bool active=true})=>
  {'sku':sku,'value1':name,'value2':'','active':active,'priceVnd':12000};
List<String> results(List<Map<String,dynamic>> items,String query,{String? group,bool sellable=false})=>
  (filterCatalogIndex(items,query:query,offset:0,groupId:group,sellableOnly:sellable).data['products'] as List)
    .map((p)=>p['id'] as String).toList();

void main(){
  test('pack SKU search stays grouped and never joins two different variants',(){
    final base=product('base','Siro','FAMILY',variants:[
      {...variant('A','Dâu'),'id':'a'},{...variant('B','Đào'),'id':'b'},
    ]);
    base['packs']=[{'productId':'pack','baseVariantId':'a','sku':'CARTON-A','unit':'Thùng',
      'unitsPerCarton':6,'priceVnd':70000}];
    final carton={...product('pack','Siro Dâu','CARTON-A'),'packBaseProductId':'base'};
    final items=[base,carton];
    expect(results(items,'CARTON-A',sellable:true),['base']);
    expect(results(items,'CARTON-A đào',sellable:true),isEmpty);
    expect(results(items,'CARTON-A dâu',sellable:true),['base']);
    final reply=filterCatalogIndex(items,query:'CARTON-A',offset:0,groupPacks:false);
    expect(reply.data['products'].single['id'],'pack');
  });
  test('forced refresh never joins an ordinary pending cache read',()async{
    final flight=CatalogIndexFlight();
    final cached=Completer<CatalogIndexSnapshot>();
    final network=Completer<CatalogIndexSnapshot>();
    final ordinary=flight.load(1,()=>cached.future);
    final forced=flight.load(1,()=>network.future,forceNetwork:true);
    expect(identical(ordinary,forced),isFalse);
    expect(identical(forced,flight.load(1,()=>throw StateError('unexpected duplicate'))),isTrue);
    cached.complete(([product('old','Old','OLD')],null));
    expect((await ordinary).$1.single['id'],'old');
    // Completion of the superseded flight must not remove the newer flight.
    expect(identical(forced,flight.load(1,()=>throw StateError('unexpected duplicate'),forceNetwork:true)),isTrue);
    network.complete(([product('new','New','NEW')],null));
    expect((await forced).$1.single['id'],'new');
    flight.close();
  });
  test('superseded typed search releases blank browse and shares the pending index',()async{
    final api=SearchFixture();
    final flight=CatalogIndexFlight();
    final started=Completer<void>();
    final gate=Completer<AuthReply>();
    var indexReads=0, browseReads=0;
    api.respond=(path,body)async{
      if(path=='search-index'){
        indexReads++;
        if(!started.isCompleted)started.complete();
        return gate.future;
      }
      expect(path,'products/search');
      expect(body?['query'],'');
      browseReads++;
      return AuthReply({'products':[product('browse','Browse','B')],'nextOffset':null});
    };
    CatalogSearch search()=>CatalogSearch(api,api.call,token:'fixture.signed',indexFlight:flight);
    final oldRequest=CatalogReadRequest();
    final obsolete=search().page(query:'old',offset:0,request:oldRequest);
    final rejected=expectLater(obsolete,throwsA(isA<CatalogSearchSuperseded>()));
    await started.future;
    oldRequest.cancel();
    await rejected;
    expect((await search().page(query:'',offset:0)).data['products'],hasLength(1));
    expect(browseReads,1);
    final latest=search().page(query:'new',offset:0);
    await Future<void>.delayed(Duration.zero);
    expect(indexReads,1);
    gate.complete(AuthReply({'products':[product('new','New','NEW'),
      product('old','Old','OLD')],'nextCursor':null}));
    expect((await latest).data['products'].single['id'],'new');
    expect(indexReads,1);
    flight.close();
  });
  test('abandoned failed index does not trigger obsolete fallback and can be retried',()async{
    final api=SearchFixture();
    final flight=CatalogIndexFlight();
    final started=Completer<void>();
    final gate=Completer<AuthReply>();
    var indexReads=0;
    api.respond=(path,body)async{
      expect(path,'search-index');
      if(++indexReads==1){started.complete();return gate.future;}
      return AuthReply({'products':[product('p','Siro','SIRO')],'nextCursor':null});
    };
    final request=CatalogReadRequest();
    final obsolete=CatalogSearch(api,api.call,token:'fixture.signed',indexFlight:flight)
      .page(query:'old',offset:0,request:request);
    final rejected=expectLater(obsolete,throwsA(isA<CatalogSearchSuperseded>()));
    await started.future;
    request.cancel();
    await rejected;
    gate.completeError(const AuthFailure('unavailable',503));
    await Future<void>.delayed(Duration.zero);
    final reply=await CatalogSearch(api,api.call,token:'fixture.signed',indexFlight:flight)
      .page(query:'siro',offset:0);
    expect(reply.data['products'],hasLength(1));
    expect(indexReads,2);
    flight.close();
  });
  test('logical search pins index for more pages and new search fetches a fresh index',()async{
    final api=SearchFixture();
    var reads=0;
    var items=[for(var i=0;i<40;i++)product('p-$i','Siro ${i.toString().padLeft(2,'0')}','CODE-$i')];
    api.respond=(path,body)async{
      expect(path,'search-index');reads++;
      return AuthReply({'products':items,'nextCursor':null});
    };
    final search=CatalogSearch(api,api.call,token:'fixture.signed');
    final first=await search.page(query:'siro',offset:0);
    items=[product('new','A Siro','SIRO'),...items];
    final more=await search.page(query:'siro',offset:30);
    expect(reads,1);
    expect((more.data['products'] as List).length,10);
    expect([...(first.data['products'] as List),...(more.data['products'] as List)]
      .map((p)=>p['id']).toSet().length,40);
    final fresh=await CatalogSearch(api,api.call,token:'fixture.signed').page(query:'siro',offset:0);
    expect(reads,2);
    expect((fresh.data['products'] as List).first['id'],'new');
  });
  test('failed index future is cleared and can be retried',()async{
    final api=SearchFixture();
    var reads=0;
    api.respond=(path,body)async{
      if(++reads==1)throw const AuthFailure('data_changed');
      return AuthReply({'products':[product('p','Siro','SIRO')],'nextCursor':null});
    };
    final search=CatalogSearch(api,api.call,token:'fixture.signed');
    await expectLater(search.page(query:'siro',offset:0),throwsA(isA<AuthFailure>()));
    expect((await search.page(query:'siro',offset:0)).data['products'],hasLength(1));
    expect(reads,2);
  });
  test('admin falls back on index failure and keeps server offsets until a fresh search',()async{
    final api=SearchFixture();
    var indexReads=0;
    final offsets=<int>[];
    api.respond=(path,body)async{
      if(path=='search-index'){
        indexReads++;
        throw const AuthFailure('not_found',404);
      }
      expect(path,'products/search');
      expect(body!['sellableOnly'],true);
      offsets.add(body['offset'] as int);
      return AuthReply({'products':[product('p-${body['offset']}','Siro','SIRO')],
        'nextOffset':body['offset']==0?30:null});
    };
    final search=CatalogSearch(api,api.call,token:'fixture.signed');
    await search.page(query:'siro',offset:0,sellableOnly:true);
    expect(search.usingServerFallback,isTrue);
    await search.page(query:'siro',offset:30,sellableOnly:true);
    expect(indexReads,1);expect(offsets,[0,30]);
  });
  test('old fallback excludes disabled groups and products and defers variant price',()async{
    final api=SearchFixture();
    api.respond=(path,body)async{
      if(path=='search-index')throw const AuthFailure('not_found',404);
      if(body!.containsKey('sellableOnly'))throw const AuthFailure('unknown_field',400);
      return AuthReply({'products':[
        product('p','Siro','SIRO',variants:[variant('V','Đào')]),
        product('off','Off','OFF',active:false),
        product('group-off','Off group','OFF-G',group:'g2',groupActive:false),
        product('outside-list','Other active group','OTHER',group:'g999'),
      ],'nextOffset':30});
    };
    final search=CatalogSearch(api,api.call,token:'fixture.signed');
    final reply=await search.page(query:'siro',offset:0,sellableOnly:true);
    expect(reply.data['products'],hasLength(2));
    expect((reply.data['products'] as List).first['legacyVariantPriceUnknown'],true);
    expect(reply.data['nextOffset'],30);
  });
  test('blank admin picker does not need search-index',()async{
    final api=SearchFixture();
    api.respond=(path,body)async{
      expect(path,'products/search');
      expect(body!['sellableOnly'],true);
      expect(body['query'],'');
      return AuthReply({'products':[product('p','Siro','SIRO')],'nextOffset':null});
    };
    final search=CatalogSearch(api,api.call,token:'fixture.signed');
    expect((await search.page(query:'',offset:0,sellableOnly:true)).data['products'],hasLength(1));
    expect(search.usingServerFallback,isFalse);
  });
  test('customer falls back to existing search on a failed index without admin flags',()async{
    final api=SearchFixture();
    final paths=<String>[];
    api.respond=(path,body)async{
      paths.add(path);
      if(path=='search-index')throw const AuthFailure('catalog_search_limit',503);
      expect(body!.containsKey('sellableOnly'),isFalse);
      return AuthReply({'products':[product('p','Siro','SIRO')],'nextOffset':null});
    };
    final search=CatalogSearch(api,api.call,token:'fixture.signed');
    expect((await search.page(query:'Siro',offset:0)).data['products'],hasLength(1));
    expect(search.usingServerFallback,isTrue);
    expect(paths,['search-index','products/search']);
  });
  test('authentication errors never trigger legacy fallback',()async{
    final api=SearchFixture();
    var reads=0;
    api.respond=(path,body)async{
      reads++;expect(path,'search-index');
      throw const AuthFailure('unauthorized',401);
    };
    final search=CatalogSearch(api,api.call,token:'fixture.signed');
    await expectLater(search.page(query:'siro',offset:0,sellableOnly:true),throwsA(isA<AuthFailure>()));
    expect(reads,1);expect(search.usingServerFallback,isFalse);
  });
  test('folds Vietnamese uppercase and decomposed accents; token order is independent',(){
    expect(foldCatalogText('  ĐÀO   SỮA / BỘT '),'dao sua / bot');
    expect(foldCatalogText('Da\u0302u'),'dau');
    final items=[product('a','Siro Đào','SP01'),{...product('b','Trà đào','SP02'),'groupName':'Trà'}];
    expect(results(items,'dao siro'),['a']);
  });
  test('exact variant SKU is first, no cross-variant token match; group and active filters',(){
    final items=[
      product('a','Siro DAO-1','FAMILY-X',variants:[variant('OTHER','Dâu')]),
      product('b','Siro Mama','TD-FAM-AABBCCDDEEFF',variants:[
        variant('DAO-1','Đào'),variant('DAU-2','Dâu'),variant('CAM-3','Cam',active:false),
      ]),
      product('c','Siro Đào','DAOC',group:'g2',groupActive:false),
    ];
    expect(results(items,'dao-1'),['b','a']);
    expect(results(items,'mama dao'),['b']);
    expect(results(items,'mama dao dau'),isEmpty);
    expect(results(items,'dao',group:'g1'),['b','a']);
    expect(results(items,'cam-3',sellable:true),isEmpty);
    expect(results(items,'dao',sellable:true),['b','a']);
    final p=(filterCatalogIndex(items,query:'DAO-1',offset:0,sellableOnly:true).data['products'] as List).first;
    expect(quickSkuLabel(p),'DAO-1');
    expect(p['maxPriceVnd'],12000);
    expect(p['matchedPriceVnd'],12000);
    expect(p.containsKey('searchVariants'),isFalse);
  });
  test('rank is applied before paging, stable and never returns partial page as complete',(){
    final items=[for(var i=0;i<40;i++)product('id-$i','Siro $i','CODE-$i'),
      product('exact','Z Siro','SIRO')];
    final a=filterCatalogIndex(items,query:'siro',offset:0);
    final b=filterCatalogIndex(items,query:'siro',offset:30);
    final first=a.data['products'] as List,second=b.data['products'] as List;
    expect(first.first['id'],'exact');expect(first.length,30);expect(second.length,11);
    expect(a.data['nextOffset'],30);expect(b.data['nextOffset'],isNull);
    expect([...first,...second].map((p)=>p['id']).toSet().length,41);
  });
}
