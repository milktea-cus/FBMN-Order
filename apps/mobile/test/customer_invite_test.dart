import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_contract.dart';
import 'package:tando/core/customer_invite_panel.dart';

class _InvitationApi implements AuthApi{
  Map<String,Object?>? invite={'code':'ABC-123','link':'https://links.example.com/npp/ABC-123','revision':1};
  int requests=0;
  bool legacy=false;
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    expect(path,'/api/v1/admin/customer-invite');
    expect(method,'GET');
    expect(body,isNull);
    expect(token,'verified-admin-session');
    requests++;
    return AuthReply({'invite':invite,if(!legacy)'nppName':'Nhà phân phối Miền Nam'});
  }
}

void main(){
  testWidgets('every image export revalidates the current NPP code and stops after revocation',(tester)async{
    tester.view.physicalSize=const Size(1000,1600);
    tester.view.devicePixelRatio=1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api=_InvitationApi();
    final exports=<Map<dynamic,dynamic>>[];
    const channel=MethodChannel('vn.tando/ui');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel,(call)async{
      if(call.method=='exportCustomerInvite')exports.add(Map<dynamic,dynamic>.from(call.arguments as Map));
      return null;
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    await tester.pumpWidget(MaterialApp(home:CustomerInvitePanel(api:api,token:'verified-admin-session',
      sessionError:(_)=>fail('unexpected invalid session'))));
    await tester.pumpAndSettle();
    expect(find.text('Mã đang hoạt động'),findsOneWidget);
    expect(api.requests,1);
    api.invite={'code':'NEW-456','link':'https://links.example.com/npp/NEW-456','revision':2};
    for(final (label,action) in [('Lưu ảnh QR (PNG)','saveQr'),('Chia sẻ ảnh QR','shareQr'),('Xuất PDF để in','printQr')]){
      await tester.ensureVisible(find.text(label));
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
      expect(exports.last,{'link':'https://links.example.com/npp/NEW-456','nppName':'Nhà phân phối Miền Nam','action':action});
    }
    expect(api.requests,4);
    expect(exports.length,3);
    api.invite=null;
    await tester.ensureVisible(find.text('Chia sẻ ảnh QR'));
    await tester.tap(find.text('Chia sẻ ảnh QR'));
    await tester.pumpAndSettle();
    expect(api.requests,5);
    expect(exports.length,3);
    expect(find.text('Chia sẻ ảnh QR'),findsNothing);
    expect(find.text('Mã nhà phân phối chưa kích hoạt hoặc không còn khả dụng.'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('legacy backend retains invitation and link sharing without named artwork',(tester)async{
    tester.view.physicalSize=const Size(1000,1600);
    tester.view.devicePixelRatio=1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api=_InvitationApi()..legacy=true;
    final calls=<MethodCall>[];
    const channel=MethodChannel('vn.tando/ui');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel,(call)async{
      calls.add(call);
      return null;
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    await tester.pumpWidget(MaterialApp(home:CustomerInvitePanel(api:api,token:'verified-admin-session',
      sessionError:(_)=>fail('unexpected invalid session'))));
    await tester.pumpAndSettle();
    expect(find.text('ABC-123'),findsOneWidget);
    expect(find.text('Mã đang hoạt động'),findsOneWidget);
    final save=find.byKey(const Key('save-invite-qr'));
    expect(save,findsOneWidget);
    expect(tester.widget<FilledButton>(save).onPressed,isNull);
    await tester.ensureVisible(find.text('Chia sẻ link mời'));
    await tester.tap(find.text('Chia sẻ link mời'));
    await tester.pumpAndSettle();
    expect(calls.where((c)=>c.method=='shareCustomerInvite').single.arguments,
      {'link':'https://links.example.com/npp/ABC-123'});
    expect(calls.where((c)=>c.method=='exportCustomerInvite'),isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  test('validate distributor display name for the printed invitation',(){
    expect(parseInvitationNppName('Nhà phân phối Miền Nam'),'Nhà phân phối Miền Nam');
    for(final value in [null,7,'',' leading','trailing ','bad\nname',List.filled(101,'x').join()]){
      expect(()=>parseInvitationNppName(value),throwsA(isA<Exception>()));
    }
  });
  test('accept only current invitation contract and exact HTTPS link',(){
    final valid={'code':'ABC-123','link':'https://links.example.com/npp/ABC-123','revision':1};
    expect(parseCustomerInvite(valid)?.code,'ABC-123');
    expect(parseCustomerInvite(null),isNull);
    for(final invalid in [
      {...valid,'link':'https://links.example.com/npp/OTHER'},
      {...valid,'link':'http://links.example.com/npp/ABC-123'},
      {...valid,'link':'https://links.example.com/npp/ABC-123?x=1'},
      {...valid,'link':'https://user@links.example.com/npp/ABC-123'},
      {...valid,'revision':0},
      {...valid,'secret':'not public'},
    ]){
      expect(()=>parseCustomerInvite(invalid),throwsA(isA<Exception>()));
    }
  });
}
