import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/brand_logo.dart';
import 'package:tando/core/catalog_images.dart';
import 'package:tando/core/npp_customer.dart';

const imageOrigin='https://fbmn-order-images.milktea-cus.workers.dev';
const brandKey='branding/fbmn-transparent-logo.webp';
const catalogKey='12345678-1234-4123-8123-123456789abc.png';

Map<String,dynamic> actualProfile(DateTime now, Object? logo)=> {
  'status':'active','instanceId':'fbmn-order','code':'NPP-FBMN-TEST',
  'name':'FBMN Order','protocolVersion':1,'apiVersion':1,
  'apiOrigin':'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build',
  'authOrigin':'https://ep-tiny-boat-bi1044kr.neonauth.c-5.ap-southeast-1.aws.neon.tech',
  'authIssuer':'https://ep-tiny-boat-bi1044kr.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth',
  'imageOrigin':imageOrigin,'revision':1,
  'expiresAt':now.add(const Duration(hours:1)).toIso8601String(),
  if(logo!=null)'logoKey':logo,
};

void main(){
  test('real commissioned profile accepts the public branding webp logo',(){
    final now=DateTime.utc(2026,12,13);
    final route=NppRoute.parse(actualProfile(now,brandKey),'NPP-FBMN-TEST',clock:now);
    expect(route.logoKey,brandKey);
    expect(route.id,'fbmn-order');
    expect(route.usable(now),isTrue);
    expect(route.confirmedSelection,contains(brandKey));
    expect(nppLogoUrl(route.imageOrigin,route.logoKey),'$imageOrigin/$brandKey');
    // The catalog read/upload key contract is unchanged.
    expect(CatalogImages.valid(brandKey),isFalse);
    expect(CatalogImages.valid(catalogKey),isTrue);
    expect(nppLogoUrl(imageOrigin,catalogKey),'$imageOrigin/v1/images/$catalogKey');
  });
  test('valid but unsupported public logo metadata retains consent binding and uses bundled fallback',(){
    final now=DateTime.utc(2026,12,13);
    for(final key in ['brand.png','branding/other.jpeg','branding/FBMN.webp']){
      final route=NppRoute.parse(actualProfile(now,key),'NPP-FBMN-TEST',clock:now);
      expect(route.logoKey,key);
      expect(route.confirmedSelection,contains(key));
      expect(nppLogoUrl(route.imageOrigin,route.logoKey),isNull);
    }
    final route=NppRoute.parse(actualProfile(now,null),'NPP-FBMN-TEST',clock:now);
    expect(route.logoKey,isNull);
    expect(nppLogoUrl(imageOrigin,null),isNull);
  });
  test('untrusted logo paths, origins and unchanged route integrity checks',(){
    final now=DateTime.utc(2026,12,13);
    for(final key in <Object>[
      'https://evil.example.com/branding/logo.webp','../logo.png','branding/../logo.png',
      '/branding/logo.png','branding/%2e%2e/logo.png','branding/logo.webp?x=1',
      'branding/logo.webp#x','branding/logo.svg','branding/logo.webp\n',
      'branding//logo.webp','a'*241+'.png',123,
    ]){
      expect(()=>NppRoute.parse(actualProfile(now,key),'NPP-FBMN-TEST',clock:now),
        throwsA(isA<AuthFailure>().having((e)=>e.code,'code','invalid_npp_route')));
      expect(nppLogoUrl(imageOrigin,key),isNull);
    }
    for(final origin in ['', 'http://example.com','https://evil.example.com/path',
      'https://127.0.0.1','https://example.com?x=1']){
      expect(nppLogoUrl(origin,brandKey),isNull);
    }
    for(final invalid in [
      {'code':'OTHER'},{'authIssuer':'https://evil.example.com/auth'},
      {'expiresAt':now.toIso8601String()},{'revision':0},{'status':'pending'},
    ]){
      expect(()=>NppRoute.parse({...actualProfile(now,brandKey),...invalid},'NPP-FBMN-TEST',clock:now),
        throwsA(isA<AuthFailure>()));
    }
  });
  testWidgets('unsupported optional logo renders the bundled Customer brand', (tester)async{
    await tester.pumpWidget(const MaterialApp(home:CatalogImageScope(
      origin:imageOrigin,child:NppBrandLogo(logoKey:'branding/other.webp',size:80))));
    expect(find.byType(TandoBrandLogo),findsOneWidget);
    expect(find.byKey(const ValueKey('npp-brand-logo')),findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
