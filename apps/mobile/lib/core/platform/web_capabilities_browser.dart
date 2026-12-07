import 'dart:convert';
import 'dart:js_interop';

@JS('tandoWebCapability')
external JSBoolean _capability(String name);
@JS('tandoWebLocation')
external JSPromise<JSString> _location();
@JS('tandoWebShare')
external JSPromise<JSString> _share(String text,bool image);
@JS('tandoWebPushPrepare')
external JSPromise<JSString> _prepare(String handle,String publicKey);
@JS('tandoWebPushEnable')
external JSPromise<JSString> _enable(String handle);
@JS('tandoWebBadge')
external JSPromise<JSString> _badge(String handle,int count);

bool _available(String name) {
  try {return _capability(name).toDart;} catch(_){return false;}
}
bool get browserLocationAvailable => _available('location');
bool get browserSharingAvailable => _available('share');
Future<Map<String,dynamic>?> browserLocation() async {
  try {
    final value=jsonDecode((await _location().toDart).toDart);
    return value is Map<String,dynamic>?value:null;
  }catch(_){return null;}
}
Future<String> browserShare(String text,bool image) async {
  try{return (await _share(text,image).toDart).toDart;}
  catch(_){return 'failed';}
}
Future<String> browserPreparePush(String handle,String publicKey) async {
  try{return (await _prepare(handle,publicKey).toDart).toDart;}
  catch(_){return 'not_ready';}
}
Future<String> browserEnablePush(String handle) async {
  try{return (await _enable(handle).toDart).toDart;}
  catch(_){return 'failed';}
}
Future<void> browserBadge(String handle,int count) async {
  try{await _badge(handle,count).toDart;}catch(_){}
}

@JS('tandoWebPushListen')
external void _listen(JSFunction callback);
@JS('tandoWebPushUnlisten')
external void _unlisten(JSFunction callback);
void Function() browserListenPush(void Function() changed) {
  final callback=changed.toJS;
  try{_listen(callback);}catch(_){}
  return () {try{_unlisten(callback);}catch(_){}};
}

@JS('tandoWebPushRenew')
external JSPromise<JSString> _renewPush(String handle);
Future<void> browserRenewPush(String handle) async {
  try{await _renewPush(handle).toDart;}catch(_){}
}
