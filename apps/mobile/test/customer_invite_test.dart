import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/customer_invite_panel.dart';

void main(){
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
