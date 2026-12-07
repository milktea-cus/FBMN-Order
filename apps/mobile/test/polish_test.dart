import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/contact_panel.dart';
import 'package:tando/core/ordering_panel.dart';
import 'package:tando/core/price_import.dart';

class PurchasedFixture implements AuthApi {
  int writes = 0;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token}) async {
    if(path.endsWith('purchased-products')){
      return const AuthReply({'products':[
        {'productId':'p','variantId':'v','sku':'SIRO-DAU','name':'Siro','variantName':'Dâu',
          'unit':'Chai','quantity':3,'priceVnd':25000,'available':true},
        {'productId':'p2','variantId':null,'sku':'CU','name':'Sản phẩm cũ','variantName':'',
          'unit':'Chai','quantity':1,'priceVnd':null,'available':false},
      ],'nextOffset':null});
    }
    if(path.endsWith('/cart')&&method=='GET'){
      return const AuthReply({'cart':{'version':null,'lines':[],'totalVnd':0}});
    }
    if(path.endsWith('/cart')&&method=='PUT'){
      writes++;
      expect(body?['items'],[{'productId':'p','variantId':'v','quantity':1}]);
      return const AuthReply({'cart':{'version':'fixture','lines':[],'totalVnd':25000}});
    }
    if(path.endsWith('/contact')){
      return const AuthReply({'phone':'0900000000'});
    }
    throw const AuthFailure('not_found',404);
  }
}

void main(){
  TestWidgetsFlutterBinding.ensureInitialized();
  const ui=MethodChannel('vn.tando/ui');
  final actions=<MethodCall>[];
  setUp((){
    actions.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ui,(call)async{
      actions.add(call);
      if(call.method=='pickPriceFile'){
        return Uint8List.fromList(utf8.encode('Mã SP,Giá\nSIRO-DAU,25000\n'));
      }
      return null;
    });
  });
  tearDown((){
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ui,null);
  });
  test('CSV accepts two columns, BOM, quotes and plain integer prices; rejects invalid input',(){
    expect(parsePriceFile(utf8.encode('\uFEFF"Mã SP";"Giá"\r\n"001-A";"12345"\r\n')),[
      {'sku':'001-A','priceVnd':12345},
    ]);
    for(final value in ['A,1\nA,2','A,-1','A,1.5','A,1,2','A,1000000000001','A,abc','A B,5','Mã SP,Giá']){
      expect(()=>parsePriceFile(utf8.encode(value)),throwsFormatException);
    }
  });
  testWidgets('price import previews before apply and sends exact confirmation', (tester)async{
    var writes=0;
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Builder(builder:(context)=>TextButton(
      onPressed:()=>showDialog<int>(context:context,builder:(_)=>PriceImportDialog(
        sessionError:(_)=>fail('unexpected session error'),
        call:(path,{String method='GET',Map<String,Object?>? body})async{
          expect(path,'prices/import');expect(method,'POST');
          expect(body?['rows'],[{'sku':'SIRO-DAU','priceVnd':25000}]);
          if(body?['mode']=='apply'){
            writes++;expect(body?['preview'],'reviewed');
            return const AuthReply({'updated':1});
          }
          return const AuthReply({'valid':true,'preview':'reviewed','rows':[
            {'sku':'SIRO-DAU','priceVnd':25000,'oldPriceVnd':20000,'name':'Siro Dâu','kind':'VARIANT','status':'OK'}
          ]});
        },
      )),child:const Text('Mở'))))));
    await tester.tap(find.text('Mở'));await tester.pumpAndSettle();
    await tester.tap(find.text('Chọn file CSV'));await tester.pumpAndSettle();
    expect(writes,0);
    expect(find.text('SIRO-DAU'),findsOneWidget);
    await tester.tap(find.text('Xác nhận cập nhật'));await tester.pumpAndSettle();
    expect(writes,1);
  });
  testWidgets('only an available purchased SKU can be added at current price', (tester)async{
    final api=PurchasedFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:PurchasedProductsPanel(
      client:OrderingClient(api,'fixture.signed'),sessionError:(_)=>fail('unexpected session error'),openCart:(){}))));
    await tester.pumpAndSettle();
    expect(find.textContaining('25.000đ'),findsOneWidget);
    expect(find.textContaining('Không còn bán'),findsOneWidget);
    final buttons=find.byWidgetPredicate((widget) =>
      widget is IconButton && widget.tooltip == 'Thêm 1 vào giỏ');
    expect(buttons,findsNWidgets(2));
    expect(tester.widget<IconButton>(buttons.first).onPressed,isNotNull);
    expect(tester.widget<IconButton>(buttons.at(1)).onPressed,isNull);
    await tester.tap(buttons.first);await tester.pumpAndSettle();
    expect(api.writes,1);
    expect(actions.any((call)=>call.method=='toast'),isTrue);
  });
  testWidgets('contact opens a choice then passes configured number to native bridge', (tester)async{
    await tester.pumpWidget(MaterialApp(home:Scaffold(appBar:AppBar(actions:[
      ContactButton(api:PurchasedFixture(),token:'fixture.signed',sessionError:(_)=>fail('unexpected session error')),
    ]))));
    await tester.tap(find.byTooltip('Liên hệ'));await tester.pumpAndSettle();
    expect(find.text('0900000000'),findsOneWidget);
    expect(find.text('Gọi điện'),findsOneWidget);
    await tester.tap(find.text('Nhắn Zalo'));await tester.pumpAndSettle();
    expect(actions.last.method,'contact');
    expect(actions.last.arguments,{'phone':'0900000000','kind':'zalo'});
  });
}
