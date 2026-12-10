import 'auth_api.dart';
import 'platform/native_channel.dart';

/// The namespace comes from the confirmed resolver result, never a push message.
abstract interface class CustomerPushTarget {
  String get pushInstanceId;
  String get pushNamespace;
}
CustomerPushTarget? customerPushTarget(AuthApi api) {
  final Object transport=api is SessionManager?api.transport:api;
  return transport is CustomerPushTarget?transport:null;
}
const _native=NativeChannel('vn.tando/push');

/// All authenticated calls use the existing renewal-aware SessionManager.
/// Closed logins are fenced between each step, including the FCM nonce wait.
Future<bool> registerCustomerPush(AuthApi api,String session,String userId,{
  required bool Function() current,
  Future<void> Function(Duration)? wait,
})async{
  final target=customerPushTarget(api);
  if(target==null||!current()){return false;}
  final prepared=await _native.invokeMapMethod<String,dynamic>('customerPrepare',
    {'scope':target.pushNamespace,'userId':userId}).timeout(const Duration(seconds:15));
  if(!current()||prepared==null){return false;}
  final generation=prepared['generation'],installation=prepared['installationId'];
  if(generation is! String||installation is! String||!RegExp(r'^[a-f0-9]{64}$').hasMatch(installation)){
    throw const AuthFailure('invalid_response');
  }
  Future<Map<String,Object?>?> proof(String endpoint,int revision,{String? challengeId})async{
    if(!current()){throw const AuthFailure('session_changed');}
    final body=await _native.invokeMapMethod<String,dynamic>('customerProof',{
      'generation':generation,'endpoint':endpoint,'expectedRevision':revision,
      'challengeId':?challengeId,
    }).timeout(const Duration(seconds:5));
    if(!current()){throw const AuthFailure('session_changed');}
    if(body==null){return null;}
    if(body['instanceId']!=target.pushInstanceId||body['userId']!=userId||
        body['installationId']!=installation||body['expectedRevision']!=revision){
      throw const AuthFailure('invalid_response');
    }
    return Map<String,Object?>.from(body);
  }
  Future<Map<String,dynamic>> send(String endpoint,Map<String,Object?>? body)async{
    if(!current()){throw const AuthFailure('session_changed');}
    if(body==null){throw const AuthFailure('invalid_response');}
    final result=await api.call('/api/v1/me/relay/$endpoint',method:'POST',body:body,token:session);
    if(!current()){throw const AuthFailure('session_changed');}
    return result.data;
  }
  int revisionOf(Map<String,dynamic> value){
    final revision=value['bindingRevision'];
    if(value.length!=2||revision is! int||revision<0||revision>=2147483647||value['active'] is! bool){
      throw const AuthFailure('invalid_response');
    }
    return revision;
  }
  final status=await send('status',await proof('status',0));
  final revision=revisionOf(status);
  if(status['active']==true&&prepared['active']==true&&prepared['tokenCurrent']==true&&
      prepared['bindingRevision']==revision){
    if(!current()){return false;}
    final valid=await _native.invokeMethod<bool>('customerCurrent',
      {'generation':generation,'bindingRevision':revision}).timeout(const Duration(seconds:5));
    return valid==true&&current();
  }
  Map<String,dynamic> registered;
  try{
    registered=await send('register',await proof('register',revision));
  }on AuthFailure catch(e){
    if(e.status!=409||e.code!='token_proof_required'){rethrow;}
    final challenge=await send('challenge',await proof('challenge',revision));
    final id=challenge['challengeId'],expires=challenge['expiresAt'];
    final until=expires is String?DateTime.tryParse(expires)?.toUtc():null;
    final now=DateTime.now().toUtc();
    if(challenge.length!=2||id is! String||!RegExp(r'^[A-Za-z0-9_-]{1,100}$').hasMatch(id)||
        until==null||!until.isAfter(now)||until.isAfter(now.add(const Duration(minutes:3)))){
      throw const AuthFailure('invalid_response');
    }
    Map<String,Object?>? claim;
    // HTTP contains no nonce. The native FCM receiver supplies it only for
    // this installation, local generation, NPP and binding revision.
    for(var attempt=0;attempt<80&&current()&&DateTime.now().toUtc().isBefore(until);attempt++){
      claim=await proof('register',revision,challengeId:id);
      if(claim!=null){break;}
      if(wait!=null){await wait(const Duration(milliseconds:250));}
      else {await Future<void>.delayed(const Duration(milliseconds:250));}
    }
    if(claim==null||!current()){return false;}
    registered=await send('register',claim);
  }
  if(revisionOf(registered)!=revision+1||registered['active']!=true){throw const AuthFailure('invalid_response');}
  if(!current()){return false;}
  return await _native.invokeMethod<bool>('customerBind',
    {'generation':generation,'bindingRevision':revision+1}).timeout(const Duration(seconds:5))==true&&current();
}

/// Native clear has already disabled display. AuthGate drains dispatched
/// requests before consuming the one-use snapshot of the old installation.
/// Revoke only an acknowledged epoch or one confirmed by a fresh signed status.
Future<String> revokeCustomerPush(AuthApi api,String session)async{
  final target=customerPushTarget(api);
  if(target==null){return session;}
  var token=session;
  void adopt(String? value){if(value!=null&&validSessionToken(value)){token=value;}}
  Map<String,Object?>? proof(Object? value){
    if(value is! Map||value['instanceId']!=target.pushInstanceId||
        value['expectedRevision'] is! int){return null;}
    return Map<String,Object?>.from(value);
  }
  Future<Map<String,dynamic>?> send(String endpoint,Map<String,Object?> body)async{
    try{
      final reply=await api.call('/api/v1/me/relay/$endpoint',method:'POST',body:body,token:token);
      adopt(reply.token);
      return reply.data;
    }on AuthFailure catch(e){
      if(!e.invalidSession&&e.status!=401&&e.status!=403){adopt(e.renewedToken);}
    }catch(_){
      // Local logout has already completed; remote cleanup is best effort.
    }
    return null;
  }
  try{
    final snapshot=await _native.invokeMapMethod<String,dynamic>('customerRevoke').timeout(const Duration(seconds:5));
    if(snapshot==null||snapshot['scope']!=target.pushNamespace){return token;}
    final fallback=proof(snapshot['fallback']),status=proof(snapshot['status']);
    Map<String,Object?>? confirmed;
    if(status!=null&&status['expectedRevision']==0){
      final response=await send('status',status);
      final revision=response?['bindingRevision'];
      final candidates=snapshot['candidates'];
      if(response?.length==2&&response?['active']==true&&revision is int&&
          revision>0&&revision<2147483647&&candidates is List){
        for(final candidate in candidates){
          final signed=proof(candidate);
          if(signed!=null&&signed['expectedRevision']==revision&&
              signed['userId']==status['userId']&&signed['installationId']==status['installationId']){
            confirmed=signed;break;
          }
        }
      }
    }
    if(confirmed!=null){await send('revoke',confirmed);}
    // A failed status must never authorize an unacknowledged future epoch.
    // The old acknowledged row can still be safely disabled by exact CAS,
    // including when a new remote epoch committed but its NPP write failed.
    if(fallback!=null&&fallback['expectedRevision']!=confirmed?['expectedRevision']){
      await send('revoke',fallback);
    }
  }catch(_){
    // The old native generation stays invalid even without network access.
  }
  return token;
}
