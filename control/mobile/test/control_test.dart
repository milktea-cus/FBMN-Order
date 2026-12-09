import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fbmn_control/control_api.dart';
import 'package:fbmn_control/main.dart';

class Fixture implements ControlClient {
  final calls=<String>[];
  bool deny=false;
  @override Future<Json> post(String action,Json body,{String? token})async{
    calls.add(action);
    if(action=='sign-in')return {'sessionToken':'fixture.signed','actor':{'subject':'super-admin','email':body['email']}};
    if(deny)throw const ControlFailure('unauthorized',401);
    if(action=='list'){
      return {'instances':[{'id':'npp-a','inventory':{'displayName':'NPP A'},'connection':'ONLINE','actualPaused':false}],'total':1};
    }
    return {'ok':true};
  }
  @override void close(){}
}
void main(){
  test('Reject arbitrary invite targets, revoked routes and unsafe origins',(){
    final route={'state':'ACTIVE','code':'ABC123','link':'https://links.example.com/npp/ABC123'};
    expect(inviteLink(route,'https://links.example.com'),route['link']);
    expect(inviteLink({...route,'state':'REVOKED'},'https://links.example.com'),isNull);
    expect(inviteLink({...route,'link':'https://evil.example.com/npp/ABC123'},'https://links.example.com'),isNull);
    for(final bad in ['http://api.example.com','https://127.0.0.1','https://user@api.example.com','https://api.example.com?secret=1','https://api.example.com:443','https://api.example.com/path','https://tando.example.com']){
      expect(safeHttps(bad,originOnly:true),isNull);
    }
  });
  test('Unauthorized response clears the RAM session; no replay',()async{
    final api=Fixture(),session=ControlSession(api);
    await session.signIn('admin@example.com','fixture');
    expect(session.authenticated,true);
    api.deny=true;
    await expectLater(session.call('command',{}),throwsA(isA<ControlFailure>()));
    expect(session.authenticated,false);
    expect(api.calls.where((x)=>x=='command').length,1);
  });
  testWidgets('Super Admin sign-in opens NPP registry without public signup',(tester)async{
    final api=Fixture();
    await tester.pumpWidget(ControlApp(client:api));
    await tester.pumpAndSettle();
    expect(find.text('FBMN Control'),findsOneWidget);
    expect(find.text('Đăng ký'),findsNothing);
    await tester.enterText(find.byType(TextField).at(0),'admin@example.com');
    await tester.enterText(find.byType(TextField).at(1),'fixture');
    await tester.ensureVisible(find.text('Đăng nhập'));
    await tester.tap(find.text('Đăng nhập'));
    await tester.pumpAndSettle();
    expect(find.text('NPP A'),findsOneWidget);
    expect(api.calls,containsAllInOrder(['sign-in','list']));
  });
}
