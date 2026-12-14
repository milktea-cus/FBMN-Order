import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/compact_ui.dart';
import 'package:tando/core/contact_panel.dart';
import 'package:tando/core/auth_api.dart';

class ContactFixture implements AuthApi {
  String phone='0900000000';
  int writes=0,reads=0;
  bool reject=false,rejectReads=false;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    expect(path,'/api/v1/admin/settings/contact');
    expect(token,'fixture.signed');
    if(method=='PUT'){
      writes++;
      if(reject)throw const AuthFailure('unavailable',503);
      phone=body!['phone'] as String;
    }else{
      reads++;
      if(rejectReads)throw const AuthFailure('unavailable',503);
    }
    return AuthReply({'phone':phone});
  }
}

void main(){
  for(final (width,scale) in [(320.0,1.0),(360.0,1.0),(320.0,1.8)]){
    testWidgets('compact admin toolbar preserves touch targets at $width / $scale',(tester)async{
      await tester.binding.setSurfaceSize(Size(width,720));
      addTearDown(()=>tester.binding.setSurfaceSize(null));
      final taps=<String>[];
      await tester.pumpWidget(MaterialApp(builder:(context,child)=>MediaQuery(
        data:MediaQuery.of(context).copyWith(textScaler:TextScaler.linear(scale)),child:child!),
        home:Scaffold(body:Padding(padding:const EdgeInsets.all(12),child:CompactAdminToolbar(
          search:const TextField(decoration:InputDecoration(labelText:'Tìm SP',isDense:true)),
          actions:[
            CompactAdminAction(label:'Lọc sản phẩm',icon:Icons.tune,onPressed:()=>taps.add('filter')),
            CompactAdminAction(label:'Thêm sản phẩm',icon:Icons.add,primary:true,onPressed:()=>taps.add('add')),
            CompactAdminAction(label:'Thao tác sản phẩm',icon:Icons.more_vert,onPressed:()=>taps.add('menu')),
          ],
        )))));
      await tester.pumpAndSettle();
      final a=find.byTooltip('Lọc sản phẩm'),b=find.byTooltip('Thêm sản phẩm'),c=find.byTooltip('Thao tác sản phẩm');
      expect(a,findsOneWidget);expect(b,findsOneWidget);expect(c,findsOneWidget);
      expect(tester.getCenter(a).dy,closeTo(tester.getCenter(b).dy,1));
      expect(tester.getCenter(a).dy,closeTo(tester.getCenter(c).dy,1));
      for(final button in [a,b,c]){
        expect(tester.getSize(button).width,greaterThanOrEqualTo(48));
        expect(tester.getSize(button).height,greaterThanOrEqualTo(48));
        await tester.tap(button);await tester.pumpAndSettle();
      }
      expect(taps,['filter','add','menu']);
      expect(tester.takeException(),isNull);
    });
  }
  testWidgets('related fields stack only when width or text scale requires it',(tester)async{
    await tester.binding.setSurfaceSize(const Size(360,720));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    Widget page(double scale)=>MaterialApp(builder:(context,child)=>MediaQuery(
      data:MediaQuery.of(context).copyWith(textScaler:TextScaler.linear(scale)),child:child!),
      home:Scaffold(body:const Padding(padding:EdgeInsets.all(12),child:CompactPair(
        first:TextField(decoration:InputDecoration(labelText:'Đơn vị tính')),
        second:TextField(decoration:InputDecoration(labelText:'Giá')),
      ))));
    await tester.pumpWidget(page(1));
    final first=find.byType(TextField).first,last=find.byType(TextField).last;
    expect(tester.getTopLeft(first).dy,tester.getTopLeft(last).dy);
    await tester.pumpWidget(page(2));await tester.pumpAndSettle();
    expect(tester.getTopLeft(last).dy,greaterThan(tester.getTopLeft(first).dy));
    expect(tester.takeException(),isNull);
  });
  testWidgets('contact settings uses a compact preview and modal; cancel or failure preserves data',(tester)async{
    final api=ContactFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:ContactSettings(
      api:api,token:'fixture.signed',sessionError:(_)=>fail('session')))));
    await tester.pumpAndSettle();
    expect(find.text('0900000000'),findsOneWidget);
    expect(find.byType(TextField),findsNothing);
    await tester.tap(find.text('Liên hệ hỗ trợ'));await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField),'0911111111');
    await tester.tap(find.text('Hủy'));await tester.pumpAndSettle();
    expect(api.writes,0);expect(find.text('0900000000'),findsOneWidget);
    await tester.tap(find.text('Liên hệ hỗ trợ'));await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField),'0922222222');
    api.reject=true;
    await tester.tap(find.text('Lưu số liên hệ'));await tester.pumpAndSettle();
    expect(find.byType(AlertDialog),findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text,'0922222222');
    api.reject=false;
    await tester.tap(find.text('Lưu số liên hệ'));await tester.pumpAndSettle();
    expect(find.byType(AlertDialog),findsNothing);expect(find.byType(TextField),findsNothing);
    expect(find.text('0922222222'),findsOneWidget);expect(api.phone,'0922222222');
  });
  testWidgets('confirmed contact save stays visible when follow-up GET fails',(tester)async{
    final api=ContactFixture();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:ContactSettings(
      api:api,token:'fixture.signed',sessionError:(_)=>fail('session')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Liên hệ hỗ trợ'));await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField),'0933333333');
    api.rejectReads=true;
    await tester.tap(find.text('Lưu số liên hệ'));await tester.pumpAndSettle();
    expect(api.phone,'0933333333');
    expect(api.writes,1);
    expect(api.reads,2);
    expect(find.byType(AlertDialog),findsNothing);
    expect(find.text('0933333333'),findsOneWidget);
    expect(find.textContaining('Chưa tải lại được:'),findsOneWidget);
    expect(find.text('0900000000'),findsNothing);
    api.rejectReads=false;
    await tester.tap(find.byTooltip('Tải lại số liên hệ'));await tester.pumpAndSettle();
    expect(api.reads,3);
    expect(api.writes,1);
    expect(find.text('0933333333'),findsOneWidget);
    expect(find.textContaining('Chưa tải lại được:'),findsNothing);
  });

}
