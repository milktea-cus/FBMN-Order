import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/npp_branding.dart';
import 'package:tando/core/brand_logo.dart';
import 'package:tando/core/catalog_images.dart';

class BrandingApi implements AuthApi{
  BrandingApi(this.name);
  String name;
  int revision=1,reads=0,writes=0;
  Completer<AuthReply>? pending;
  @override Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    if(method=='PUT'){writes++;revision++;name=body!['shortName'] as String;}
    else{reads++;if(pending!=null)return pending!.future;}
    return AuthReply({'revision':revision,'shortName':name,'logoKey':null});
  }
}
const actions=[Icon(Icons.notifications_none,key:ValueKey('bell')),Icon(Icons.phone_outlined,key:ValueKey('phone')),
  Icon(Icons.shopping_cart_outlined,key:ValueKey('cart'))];
void main(){
  test('name wraps by two words and rejects more than four',(){
    expect(headerLines('Văn phòng Phương Nam'),['Văn phòng','Phương Nam']);
    expect(headerLines('Văn phòng Phương Nam dài'),['Văn phòng','Phương Nam…']);
    expect(validHeaderName('Một hai ba bốn năm'),isFalse);
    expect(validHeaderName('NPP\nA'),isFalse);
    expect(NppBranding.parse({'revision':1,'shortName':'NPP A','logoKey':null}).shortName,'NPP A');
    expect(()=>NppBranding.parse({'revision':1,'shortName':'NPP A','logoKey':'https://evil.example/logo.png'}),
      throwsA(isA<AuthFailure>()));
  });
  for(final width in [320.0,360.0,430.0]){
    testWidgets('three icons stay centered and fixed at width $width',(tester)async{
      await tester.binding.setSurfaceSize(Size(width,640));
      addTearDown(()=>tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(const MaterialApp(home:Scaffold(body:Align(alignment:Alignment.topCenter,
        child:SizedBox(height:56,child:Padding(padding:EdgeInsets.symmetric(horizontal:8),
          child:NppHeaderLayout(name:'Văn phòng Phương Nam',actions:actions)))))));
      expect(tester.takeException(),isNull);
      expect(find.text('Văn phòng'),findsOneWidget);
      expect(find.text('Phương Nam'),findsOneWidget);
      expect(tester.getCenter(find.byKey(const ValueKey('phone'))).dx,closeTo(width/2,0.01));
      expect(tester.getCenter(find.byKey(const ValueKey('bell'))).dx,closeTo(width/2-48,0.01));
      expect(tester.getCenter(find.byKey(const ValueKey('cart'))).dx,closeTo(width/2+48,0.01));
      expect(tester.getSize(find.byType(NppHeaderIdentity)).width,lessThan(width/2));
      expect(find.byType(TandoBrandLogo),findsOneWidget);
    });
  }
  testWidgets('unconfigured customer preserves trusted Resolver brand logo',(tester)async{
    final api=BrandingApi('')..revision=0;
    const origin='https://images.example.invalid',key='branding/fbmn-transparent-logo.webp';
    await tester.pumpWidget(MaterialApp(home:CatalogImageScope(origin:origin,child:Scaffold(
      body:CustomerNppHeader(api:api,token:'test.signed',fallbackName:'NPP A',fallbackLogo:key,
        actions:actions,refreshSerial:0,sessionError:(_){})))));
    expect(find.byType(NppBrandLogo),findsOneWidget);
    expect(tester.widget<NppBrandLogo>(find.byType(NppBrandLogo)).logoKey,key);
    expect(find.byKey(const ValueKey('npp-brand-logo')),findsOneWidget);
    final image=tester.widget<Image>(find.byKey(const ValueKey('npp-brand-logo')));
    expect((image.image as NetworkImage).url,'$origin/$key');
    await tester.pumpAndSettle();
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('customer re-reads on tab navigation and does not retain branding across API switch',(tester)async{
    final a=BrandingApi('NPP Alpha'),b=BrandingApi('NPP Beta');
    Widget page(BrandingApi api,int serial)=>MaterialApp(home:Scaffold(body:CustomerNppHeader(
      api:api,token:'test.signed',fallbackName:'Nhà phân phối',actions:actions,
      refreshSerial:serial,sessionError:(_){})));
    await tester.pumpWidget(page(a,0));await tester.pumpAndSettle();
    expect(find.text('NPP Alpha'),findsOneWidget);
    a.name='NPP Mới';
    await tester.pumpWidget(page(a,1));await tester.pumpAndSettle();
    expect(find.text('NPP Mới'),findsOneWidget);
    a.pending=Completer<AuthReply>();
    await tester.pumpWidget(page(a,2));await tester.pump();
    await tester.pumpWidget(page(b,2));await tester.pumpAndSettle();
    expect(find.text('NPP Beta'),findsOneWidget);
    a.pending!.complete(const AuthReply({'revision':2,'shortName':'NPP Cũ','logoKey':null}));
    await tester.pumpAndSettle();
    expect(find.text('NPP Cũ'),findsNothing);
    expect(find.text('NPP Beta'),findsOneWidget);
  });
  testWidgets('tab refresh during an in-flight read is coalesced and not lost',(tester)async{
    final api=BrandingApi('NPP Mới')..pending=Completer<AuthReply>();
    Widget page(int serial)=>MaterialApp(home:Scaffold(body:CustomerNppHeader(
      api:api,token:'test.signed',actions:actions,refreshSerial:serial,sessionError:(_){})));
    await tester.pumpWidget(page(0));await tester.pump();
    expect(api.reads,1);
    await tester.pumpWidget(page(1));await tester.pumpWidget(page(2));
    expect(api.reads,1);
    final old=api.pending!;api.pending=null;
    old.complete(const AuthReply({'revision':1,'shortName':'NPP Cũ','logoKey':null}));
    await tester.pumpAndSettle();
    expect(api.reads,2);
    expect(find.text('NPP Mới'),findsOneWidget);
    expect(find.text('NPP Cũ'),findsNothing);
  });
  testWidgets('owner editor shows live preview and saves a bounded name',(tester)async{
    final api=BrandingApi('NPP Alpha');
    await tester.pumpWidget(MaterialApp(home:NppBrandingSettings(api:api,token:'test.signed',sessionError:(_){})));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField),'Văn phòng Phương Nam');
    await tester.pump();
    expect(find.text('Văn phòng'),findsOneWidget);
    expect(find.text('Phương Nam'),findsOneWidget);
    await tester.ensureVisible(find.text('Lưu nhận diện'));
    await tester.tap(find.text('Lưu nhận diện'));await tester.pumpAndSettle();
    expect(api.writes,1);
    expect(api.name,'Văn phòng Phương Nam');
  });
}
