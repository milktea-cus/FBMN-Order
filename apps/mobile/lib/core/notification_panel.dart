import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'platform/native_channel.dart';
import 'platform/web_capabilities.dart';
import 'auth_api.dart';
import 'customer_push.dart';
import 'retained_tabs.dart';
import 'ui_feedback.dart';
import 'catalog_panel.dart';
import 'ordering_panel.dart';
import 'count_badge.dart';

/// FCM tokens never enter logs or session storage. Native binding is accepted
/// only if the encrypted login generation is still the one that requested it.
class PushDevice {
  static const _native=NativeChannel('vn.tando/push');
  static Object? _owner;
  static void listen(Object owner,VoidCallback changed){
    if(!NativeChannel.available)return;
    _owner=owner;
    _native.setMethodCallHandler((call)async{
      if(identical(_owner,owner)&&call.method=='changed')changed();
    });
  }
  static void stopListening(Object owner){
    if(!identical(_owner,owner))return;
    _owner=null;
    _native.setMethodCallHandler(null);
  }
  static Future<String?> marker()async{
    try{return await _native.invokeMethod<String>('marker').timeout(const Duration(seconds:3));}
    catch(_){return null;}
  }
  static Future<Map<String,dynamic>?> registration() async {
    try { return await _native.invokeMapMethod<String,dynamic>('registration').timeout(const Duration(seconds:15)); }
    catch (_) {return null;}
  }
  static Future<bool> bind(String generation,String userId) async {
    try{return await _native.invokeMethod<bool>('bind',{'generation':generation,'userId':userId})==true;}
    catch(_){return false;}
  }
  static Future<bool> permission() async {
    try{return await _native.invokeMethod<bool>('permission')==true;}
    catch(_){return false;}
  }
  /// Cleanup is intentionally outside the closed login scope. Keep a renewal
  /// in memory for the subsequent provider sign-out; never persist it again.
  static Future<String> revoke(AuthApi api,String session) async {
    if(customerPushTarget(api)!=null){return revokeCustomerPush(api,session);}
    String latest(String? value) => value != null && validSessionToken(value) ? value : session;
    try {
      final id=await _native.invokeMethod<String>('installationId').timeout(const Duration(seconds:5));
      if(id!=null) {
        // The underlying HTTP transport already has a bounded deadline.
        // An earlier outer timeout could discard a successful renewal.
        final reply=await api.call('/api/v1/me/devices/revoke',method:'POST',
          body:{'installationId':id},token:session);
        return latest(reply.token);
      }
    } on AuthFailure catch (error) {
      if (!error.invalidSession && error.status != 401 && error.status != 403) {
        return latest(error.renewedToken);
      }
    } catch (_) {
      // Native session clear already invalidated the local recipient.
    }
    return session;
  }
}

class NotificationBell extends StatefulWidget {
  const NotificationBell({super.key,required this.api,required this.account,required this.token,
    required this.sessionError,required this.openOrder});
  final AuthApi api;
  final AuthAccount account;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  final ValueChanged<String> openOrder;
  @override
  State<NotificationBell> createState()=>_NotificationBellState();
}
class _NotificationBellState extends State<NotificationBell> with WidgetsBindingObserver {
  int unread=0, pulse=0, _countSerial=0, _appliedCountSerial=0;
  int? _ownRevision;
  bool loading=false,registering=false,_again=false,_forceAgain=false,_haveInbox=false,_backgrounded=false;
  String? _marker,_latestId;
  StreamSubscription<Set<ReadDomain>>? _changes;
  static const _orderDomains={ReadDomain.orders,ReadDomain.history,ReadDomain.reports,ReadDomain.crm};
  String? registeredToken,registeredGeneration;
  Timer? timer;
  void Function()? _stopWebPush;
  bool _preparingWebPush=false;
  String _webPushState='not_ready';
  bool get _browserAuth => !NativeChannel.available && widget.api is SessionManager &&
      (widget.api as SessionManager).store is BrowserSessionStore;
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body})=>
    widget.api.call('/api/v1/me/$path',method:method,body:body,token:widget.token);
  @override
  void initState(){
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {if(mounted)refresh();});
    final api=widget.api;
    if(api is SessionManager){
      _changes=api.readChanges.listen((domains){
        if(mounted&&domains.contains(ReadDomain.notifications)&&
            api.readRevision(ReadDomain.notifications)!=_ownRevision){
          refresh();
        }
      });
    }
    if(supportsNativeAuth(api)) {
      PushDevice.listen(this,(){
        if(mounted&&WidgetsBinding.instance.lifecycleState==AppLifecycleState.resumed)refresh();
      });
    }
    if(_browserAuth){
      _stopWebPush=browserListenPush((){
        if(mounted&&WidgetsBinding.instance.lifecycleState==AppLifecycleState.resumed)refresh(force:true);
      });
    }
    if(supportsNativeAuth(api)||_browserAuth){
      timer=Timer.periodic(const Duration(seconds:120),(_){
        if(mounted&&WidgetsBinding.instance.lifecycleState==AppLifecycleState.resumed)refresh(force:true);
      });
    }
  }
  @override
  void didChangeAppLifecycleState(AppLifecycleState state){
    if(state==AppLifecycleState.paused||state==AppLifecycleState.hidden)_backgrounded=true;
    if(state==AppLifecycleState.resumed){
      final force=_backgrounded;
      _backgrounded=false;
      refresh(force:force);
    }
  }
  void _invalidateInbox(SessionManager api,Set<ReadDomain> domains){
    api.invalidateReads(domains);
    _ownRevision=api.readRevision(ReadDomain.notifications);
  }
  // Order successful counts by request start, not completion. A pending or
  // failed newer request must not discard an otherwise valid server count;
  // once a newer count is published, an older response cannot replace it.
  int _beginCountRequest()=>++_countSerial;
  void _publishUnread(int count,int serial){
    if(!mounted||count<0||serial<=_appliedCountSerial)return;
    _appliedCountSerial=serial;
    if(_browserAuth)unawaited(browserBadge(widget.token,count));
    if(count==unread)return;
    setState((){
      if(count>unread)pulse++;
      unread=count;
    });
  }
  @override
  void dispose(){timer?.cancel();_stopWebPush?.call();unawaited(_changes?.cancel());PushDevice.stopListening(this);WidgetsBinding.instance.removeObserver(this);super.dispose();}
  Future<bool> register()async{
    if(registering||!supportsNativeAuth(widget.api))return false;
    registering=true;
    try{
      if(customerPushTarget(widget.api)!=null){
        return await registerCustomerPush(widget.api,widget.token,widget.account.id,current:()=>mounted);
      }
      final value=await PushDevice.registration();
      if(!mounted||value==null)return false;
      final id=value['installationId'],token=value['token'],generation=value['generation'];
      if(id is! String||token is! String||generation is! String)return false;
      if(registeredToken!=token||registeredGeneration!=generation){
        await call('devices/register',method:'POST',body:{'installationId':id,'token':token});
        if(!mounted||!await PushDevice.bind(generation,widget.account.id))return false;
        registeredToken=token;registeredGeneration=generation;
      }
      return true;
    }catch(e){
      if(mounted&&e is AuthFailure&&e.invalidSession)widget.sessionError(e);
      return false;
    }finally{registering=false;}
  }
  Future<void> refresh({bool force=false,bool recovery=false})async{
    if(!mounted)return;
    if(loading){_again=true;_forceAgain=_forceAgain||force;return;}
    loading=true;
    var pushed=false,retry=false;
    try{
      final api=widget.api;
      if(supportsNativeAuth(api)){
        final marker=await PushDevice.marker();
        if(!mounted)return;
        if(marker!=null&&marker.isNotEmpty&&marker!=_marker){
          _marker=marker;
          pushed=true;
          if(api is SessionManager)_invalidateInbox(api,{..._orderDomains,ReadDomain.notifications});
        }
      }
      if(force&&!pushed&&api is SessionManager)_invalidateInbox(api,{ReadDomain.notifications});
      final serial=_beginCountRequest();
      final reply=await call('notifications');
      final count=reply.data['unread'];
      if(count is! int||count<0)throw const AuthFailure('invalid_response');
      if(mounted){
        final list=reply.data['notifications'];
        final latest=list is List&&list.isNotEmpty&&list.first is Map
            ? (list.first as Map)['id'] : null;
        final id=latest is String?latest:null;
        if(!pushed&&_haveInbox&&id!=_latestId&&id!=null&&api is SessionManager){
          api.invalidateReads(_orderDomains);
        }
        _haveInbox=true;
        _latestId=id;
        _publishUnread(count,serial);
      }
    }catch(e){
      if(mounted&&e is AuthFailure&&e.invalidSession){
        widget.sessionError(e);
      }else if(mounted&&!recovery&&(force||pushed)&&
          !(e is AuthFailure&&e.code=='session_changed')){
        // The self-invalidation was already consumed. Preserve one recovery
        // attempt on failure, without repeating the invalidation or polling.
        retry=true;
      }
    }
    finally{
      loading=false;
      if(mounted&&_again){
        final forceNext=_forceAgain;
        _again=false;_forceAgain=false;
        unawaited(refresh(force:forceNext));
      }else if(mounted&&!_backgrounded&&retry){
        unawaited(refresh(recovery:true));
      }
    }
    if(mounted){
      if(_browserAuth){
        await _prepareWebPush();
        if(mounted&&_webPushState=='ready')await browserRenewPush(widget.token);
      }else{
        await register();
      }
    }
  }
  Future<void> _prepareWebPush()async{
    if(!_browserAuth||_preparingWebPush||_webPushState=='ready')return;
    _preparingWebPush=true;
    try{
      final reply=await call('web-push/config');
      if(!mounted)return;
      final key=reply.data['publicKey'];
      _webPushState=key is String?await browserPreparePush(widget.token,key):'unconfigured';
    }catch(_){_webPushState='not_ready';}
    finally{_preparingWebPush=false;}
  }
  Future<String> enablePush()async{
    if(_browserAuth){
      // The direct tap must invoke subscribe before waiting on any network.
      if(_webPushState!='ready'){
        await _prepareWebPush();
        return switch(_webPushState){
          'ready'=>'Đã sẵn sàng. Bấm Bật thông báo đẩy lần nữa.',
          'unconfigured'=>'Thông báo Web chưa được cấu hình.',
          'unsupported'=>'Hãy cài ứng dụng lên màn hình chính và dùng trình duyệt hỗ trợ.',
          _=>'Chưa sẵn sàng. Kiểm tra mạng rồi thử lại.',
        };
      }
      final result=await browserEnablePush(widget.token);
      if(!mounted)return 'Phiên đã thay đổi.';
      if(result=='not_ready'||result=='session_changed')_webPushState='not_ready';
      return switch(result){
        'enabled'=>'Đã đăng ký thiết bị nhận thông báo.',
        'denied'=>'Chưa cấp quyền thông báo. Kiểm tra Cài đặt thiết bị.',
        'unsupported'=>'Hãy cài ứng dụng lên màn hình chính và dùng trình duyệt hỗ trợ.',
        'session_changed'=>'Phiên đã thay đổi. Đăng nhập lại.',
        _=>'Chưa đăng ký được thông báo. Thử lại.',
      };
    }
    if(!supportsNativeAuth(widget.api))return 'Thông báo đẩy chỉ có ở bản ứng dụng thật.';
    if(!await PushDevice.permission())return 'Chưa cấp quyền thông báo. Kiểm tra quyền trong Cài đặt Android.';
    return await register()?'Đã đăng ký thiết bị nhận thông báo.':'Chưa đăng ký được Firebase. Thử lại hoặc kiểm tra cấu hình.';
  }
  Future<void> open()async{
    final id=await showDialog<String>(context:context,builder:(_)=>_InboxDialog(
      api:widget.api,token:widget.token,sessionError:widget.sessionError,
      enablePush:enablePush,beginCountRequest:_beginCountRequest,onUnread:_publishUnread));
    if(!mounted)return;
    if(id!=null)widget.openOrder(id);
    await refresh();
  }
  @override
  Widget build(BuildContext context)=>IconButton(tooltip:'Thông báo',onPressed:open,
    icon:RedCountBadge(key:const ValueKey('notification-count-badge'),count:unread,
      child:TweenAnimationBuilder<double>(key:ValueKey(pulse),
        tween:Tween(begin:0.0,end:1.0),duration:const Duration(milliseconds:650),
        builder:(context,value,child)=>Transform.rotate(
          angle:unread>0?math.sin(value*math.pi*6)*0.28*(1-value):0,
          child:child),child:const Icon(Icons.notifications_none))));
}

class _InboxDialog extends StatefulWidget{
  const _InboxDialog({required this.api,required this.token,required this.sessionError,
    required this.enablePush,required this.beginCountRequest,required this.onUnread});
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  final Future<String> Function() enablePush;
  final int Function() beginCountRequest;
  final void Function(int,int) onUnread;
  @override
  State<_InboxDialog> createState()=>_InboxDialogState();
}
class _InboxDialogState extends State<_InboxDialog> with RetainedReads<_InboxDialog>{
  @override
  AuthApi get retainedApi=>widget.api;
  @override
  Set<ReadDomain> get retainedDomains=>{ReadDomain.notifications};
  @override
  Duration get retainedTtl=>const Duration(seconds:120);
  @override
  bool get retainedBusy=>busy;
  @override
  Future<void> reloadRetained()=>load(retain:true);
  int pages=1;
  List<Map<String,dynamic>> items=[];
  int? next;
  bool busy=false;
  String? error;
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body})=>
    widget.api.call('/api/v1/me/$path',method:method,body:body,token:widget.token);
  @override
  void initState(){super.initState();load();}
  void fail(Object e){if(!mounted)return;setState(()=>error=authMessage(e));if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);}
  Future<void> refresh()async{
    final api=retainedApi;
    if(api is SessionManager)api.invalidateReads(retainedDomains);
    await load(retain:true);
  }
  Future<void> load({bool more=false,bool retain=false})async{
    if(busy||(more&&next==null))return;
    retainedReadStarted();
    // Loading additional pages alone does not publish an unread count.
    final serial=more?null:widget.beginCountRequest();
    setState((){busy=true;error=null;});
    try{
      final reply=await retainedPages((offset)async{
        final page=await (offset==0?call('notifications'):
          call('notifications/search',method:'POST',body:{'offset':offset}));
        // The global unread count is already present on page one. Publish it
        // independently of the retained list, whose later pages may fail.
        if(mounted&&offset==0&&serial!=null){
          retainedReadCheck();
          final count=page.data['unread'];
          if(count is int)widget.onUnread(count,serial);
        }
        return page;
      },'notifications',retain?pages:1,start:more?next!:0);
      final data=rows(reply.data['notifications']);
      retainedReadCheck();
      if(mounted){
        setState((){items=more?[...items,...data]:data;next=reply.data['nextOffset'] as int?;
          if(more){pages++;}else{if(!retain)pages=1;retainedReadSucceeded();}});
      }
    }catch(e){fail(e);}
    finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  Future<void> read(Map<String,dynamic>? item)async{
    if(busy)return;
    final serial=widget.beginCountRequest();
    setState((){busy=true;error=null;});
    try{
      final reply=await call(item==null?'notifications/read-all':'notifications/read',method:'POST',
        body:item==null?{}:{'id':itemId(item)});
      if(!mounted)return;
      final count=reply.data['unread'];
      if(count is int)widget.onUnread(count,serial);
      if(item==null){tandoToast(context,'Đã đánh dấu đọc tất cả.');}
      final id=item?['orderId'];
      if(id is String&&RegExp(r'^[A-Za-z0-9_-]{1,100}$').hasMatch(id)){Navigator.pop(context,id);return;}
    }catch(e){
      if(mounted){
        tandoToast(context,authMessage(e),error:true);
        if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
      }
      return;
    }
    finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
    if(mounted)await load(retain:true);
  }
  Future<void> enable()async{
    if(busy)return;
    setState(()=>busy=true);
    final value=await widget.enablePush();
    if(mounted){setState(()=>busy=false);tandoToast(context,value);retainedFinished();}
  }
  @override
  Widget build(BuildContext context)=>AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),title:const Text('Thông báo'),
    content:SizedBox(width:480,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      Wrap(spacing:8,children:[
        TextButton.icon(onPressed:busy?null:enable,icon:const Icon(Icons.notifications_active_outlined),label:const Text('Bật thông báo đẩy')),
        TextButton(onPressed:busy?null:()=>read(null),child:const Text('Đọc tất cả')),
      ]),
      if(busy)const LinearProgressIndicator(),if(error!=null)Text(error!),
      if(!busy&&error==null&&items.isEmpty)const Padding(padding:EdgeInsets.all(16),child:Text('Chưa có thông báo.')),
      for(final item in items)ListTile(contentPadding:EdgeInsets.zero,
        leading:Icon(item['readAt']==null?Icons.mark_email_unread_outlined:Icons.mark_email_read_outlined),
        title:Text(asText(item['title']),style:TextStyle(fontWeight:item['readAt']==null?FontWeight.bold:FontWeight.normal)),
        subtitle:Text('${item['body']}\n${orderTime(item['createdAt'])}'),onTap:busy?null:()=>read(item)),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
      TextButton(onPressed:busy?null:refresh,child:const Text('Tải lại')),
    ]))),
    actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Đóng'))],
  );
}
