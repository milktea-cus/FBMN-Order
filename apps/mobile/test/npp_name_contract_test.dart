import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/auth_api.dart';
import 'package:tando/core/npp_customer.dart';

void main(){
  test('Resolver display name matches the Control inventory 100-unit boundary',(){
    final now=DateTime.utc(2026,12,9);
    Map<String,dynamic> data(String name)=>{
      'instanceId':'npp-a','code':'NPP-A','name':name,'status':'active','protocolVersion':1,'apiVersion':1,
      'apiOrigin':'https://api-a.example.com','authOrigin':'https://auth-a.example.com',
      'authIssuer':'https://auth-a.example.com/db/auth','imageOrigin':'https://img-a.example.com',
      'revision':1,'expiresAt':now.add(const Duration(hours:1)).toIso8601String(),
    };
    for(final length in [80,81,100]){
      final name='N'*length;
      expect(NppRoute.parse(data(name),'NPP-A',clock:now).name,name);
    }
    for(final name in ['N'*101,'',' NPP','NPP\n']){
      expect(()=>NppRoute.parse(data(name),'NPP-A',clock:now),throwsA(isA<AuthFailure>()));
    }
  });
}
