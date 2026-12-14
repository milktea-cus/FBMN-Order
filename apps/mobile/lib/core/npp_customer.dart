import 'dart:convert';
import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'app.dart';
import 'brand_logo.dart';
import 'catalog_images.dart';
import 'customer_push.dart';
import 'platform/native_channel.dart';

/// Public resolver v1. Only the build-trusted resolver can name an API;
/// a routing code, QR or link cannot contain an arbitrary backend URL.
final _codePattern=RegExp(r'^[A-Z0-9][A-Z0-9_-]{2,47}$');
String? nppCode(String input,{required String linkOrigin}){
  final raw=input.trim();
  if(_codePattern.hasMatch(raw.toUpperCase())&&raw.length<=48){return raw.toUpperCase();}
  final origin=CatalogImages.parseOrigin(linkOrigin);
  final uri=Uri.tryParse(raw);
  if(origin==null||uri==null||uri.scheme!='https'||uri.origin!=origin||
    uri.userInfo.isNotEmpty||uri.hasQuery||uri.hasFragment||
    uri.pathSegments.length!=2||uri.pathSegments.first!='npp'){return null;}
  final code=uri.pathSegments.last.toUpperCase();
  if(!_codePattern.hasMatch(code)||raw!='$origin/npp/${uri.pathSegments.last}'){return null;}
  return code;
}
class NppRoute{
  const NppRoute._({required this.id,required this.code,required this.name,
    required this.apiOrigin,required this.authOrigin,required this.authIssuer,
    required this.imageOrigin,required this.revision,required this.expiresAt,this.logoKey});
  final String id,code,name,apiOrigin,authOrigin,authIssuer,imageOrigin;
  final int revision;
  final DateTime expiresAt;
  final String? logoKey;
  String get namespace=>'$id|$apiOrigin|$authIssuer';
  // Legacy plaintext records are comparison metadata only. Only the native
  // authenticated binding can restore an already-confirmed transport target.
  List<Object?> get _confirmationFields=>[code,id,name,apiOrigin,authOrigin,authIssuer,imageOrigin,logoKey];
  String get confirmedSelection=>jsonEncode([..._confirmationFields,revision]);
  String get sealedSelection=>'$_bindingPrefix$confirmedSelection';
  bool usable(DateTime now)=>now.toUtc().isBefore(expiresAt);
  static NppRoute parse(Map<String,dynamic> data,String requested,{DateTime? clock}){
    final now=(clock??DateTime.now()).toUtc();
    final raw=data['expiresAt'];
    final expires=raw is String&&raw.length<=40?DateTime.tryParse(raw)?.toUtc():null;
    if(expires==null||!expires.isAfter(now)||expires.isAfter(now.add(const Duration(hours:24)))){
      throw const AuthFailure('invalid_npp_route');
    }
    return _identity(data,requested,expires);
  }
  // A binding is not a fresh invitation. Its origin/issuer remain fixed and
  // the NPP authorizes every request; it cannot be used to resolve a new code.
  static NppRoute _identity(Map<String,dynamic> data,String requested,DateTime expires){
    if(data['status']!='active'){throw const AuthFailure('npp_route_unavailable');}
    String text(String k,int max){
      final v=data[k];
      if(v is! String||v.isEmpty||v.length>max||v.trim()!=v||
        RegExp(r'[\x00-\x1f\x7f]').hasMatch(v)){throw const AuthFailure('invalid_npp_route');}
      return v;
    }
    String origin(String k){
      final v=CatalogImages.parseOrigin(text(k,253));
      if(v==null){throw const AuthFailure('invalid_npp_route');}
      return v;
    }
    // Control inventory and Resolver v1 permit display names up to 100 units.
    final id=text('instanceId',63),code=text('code',48),name=text('name',100);
    final api=origin('apiOrigin'),auth=origin('authOrigin'),image=origin('imageOrigin');
    final issuer=text('authIssuer',300);
    final u=Uri.tryParse(issuer);
    final revision=data['revision'];
    final logo=data['logoKey'];
    if(data['protocolVersion']!=1||data['apiVersion']!=1||code!=requested||
      !_codePattern.hasMatch(code)||!RegExp(r'^[a-z][a-z0-9-]{1,62}$').hasMatch(id)||
      u==null||u.origin!=auth||u.scheme!='https'||u.userInfo.isNotEmpty||u.hasQuery||u.hasFragment||
      !RegExp(r'^https://[a-z0-9.-]+(?:/[A-Za-z0-9_-]+)*$').hasMatch(issuer)||
      api==auth||revision is! int||revision<1||
      (logo!=null&&!validNppLogoKey(logo))){throw const AuthFailure('invalid_npp_route');}
    return NppRoute._(id:id,code:code,name:name,apiOrigin:api,authOrigin:auth,
      authIssuer:issuer,imageOrigin:image,revision:revision,expiresAt:expires,logoKey:logo as String?);
  }
}

typedef NppResolver=Future<NppRoute> Function(String code);
typedef NppApiFactory=AuthApi Function(NppRoute route);
typedef NppStoreFactory=SessionStore Function(NppRoute route);

/// A scoped native transport retains native auth/push/logout capabilities.
/// Production owns one HTTP client; the optional delegate is for contract tests.
class NppBoundApi extends TandoAuthApi implements CustomerPushTarget{
  NppBoundApi(this.route,this.transport,{DateTime Function()? clock,this.resolver,bool confirmedBinding=false})
      :_clock=clock??DateTime.now,_confirmed=confirmedBinding,_current=route,super(origin:route.apiOrigin);
  final bool _confirmed;
  final NppRoute route;
  final AuthApi? transport;
  final DateTime Function() _clock;
  final NppResolver? resolver;
  @override String get pushInstanceId=>route.id;
  @override String get pushNamespace=>route.namespace;
  NppRoute _current;
  Future<NppRoute>? _refreshing;
  bool _closed=false;
  Future<NppRoute> _refresh() async {
    final lookup=resolver;
    if(lookup==null){throw const AuthFailure('npp_route_unavailable',503);}
    final fresh=await lookup(route.code);
    if(_closed){throw const AuthFailure('session_changed');}
    if(!fresh.usable(_clock())||fresh.namespace!=route.namespace||
      fresh.code!=route.code||fresh.imageOrigin!=route.imageOrigin||
      fresh.name!=route.name||fresh.logoKey!=route.logoKey||fresh.revision<_current.revision){
      throw const AuthFailure('invalid_npp_route');
    }
    _current=fresh;
    return fresh;
  }
  Future<void> _ensureCurrent() async {
    if(_closed){throw const AuthFailure('session_changed');}
    // Only explicitly confirmed and securely persisted bindings are exempt
    // from invitation TTL. No remote lookup may silently redirect them.
    if(_confirmed||_current.usable(_clock())){return;}
    final pending=_refreshing??=_refresh();
    try{await pending;}finally{if(identical(_refreshing,pending)){_refreshing=null;}}
    if(_closed){throw const AuthFailure('session_changed');}
  }
  @override
  void close(){
    if(_closed){return;}
    _closed=true;
    super.close();
    final target=transport;
    if(target is TandoAuthApi)target.close();
  }
  @override
  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body,String? token})async{
    await _ensureCurrent();
    if(_closed){throw const AuthFailure('session_changed');}
    // Shared Customer must never use the NPP Admin Firebase registration path.
    if(path.startsWith('/api/v1/me/devices/')){throw const AuthFailure('not_configured',503);}
    if(path.startsWith('/api/v1/me/relay/')&&body?['instanceId']!=route.id){
      throw const AuthFailure('invalid_response');
    }
    final delegate=transport;
    final result=delegate==null
      ?await super.call(path,method:method,body:body,token:token)
      :await delegate.call(path,method:method,body:body,token:token);
    if(_closed){throw const AuthFailure('session_changed');}
    return result;
  }
}

const _bindingPrefix='binding:v2:';
class _SavedSelection{
  const _SavedSelection(this.code,this.binding,this.revision,[this.trustedRoute]);
  final String code;
  final String? binding;
  final int? revision;
  final NppRoute? trustedRoute;
  static _SavedSelection? parse(String? raw){
    if(raw==null||raw.length>4096)return null;
    // Old APKs stored only the code. Restore the input, not consent.
    if(_codePattern.hasMatch(raw))return _SavedSelection(raw,null,null);
    try{
      final sealed=raw.startsWith(_bindingPrefix);
      final value=jsonDecode(sealed?raw.substring(_bindingPrefix.length):raw);
      if(value is! List||value.length!=9||
        value.take(7).any((v)=>v is! String||v.isEmpty)||
        !_codePattern.hasMatch(value[0] as String)||
        (value[7]!=null&&value[7] is! String)||value[8] is! int||
        (value[8] as int)<1){return null;}
      // Native never returns this prefix for legacy plaintext. Revalidate
      // all identity fields without treating the record as a valid invitation.
      final route=sealed?NppRoute._identity({
        'status':'active','protocolVersion':1,'apiVersion':1,
        'code':value[0],'instanceId':value[1],'name':value[2],
        'apiOrigin':value[3],'authOrigin':value[4],'authIssuer':value[5],
        'imageOrigin':value[6],'logoKey':value[7],'revision':value[8],
      },value[0] as String,DateTime.fromMillisecondsSinceEpoch(0,isUtc:true)):null;
      return _SavedSelection(value[0] as String,jsonEncode(value.take(8).toList()),value[8] as int,route);
    }catch(_){return null;}
  }
  bool matches(NppRoute route)=>binding==jsonEncode(route._confirmationFields)&&
    revision!=null&&route.revision>=revision!;
}

const _cleanupPrefix='cleanup:';
String? _cleanupNamespace(String raw){
  if(!raw.startsWith(_cleanupPrefix))return null;
  final scope=raw.substring(_cleanupPrefix.length);
  final parts=scope.split('|');
  if(scope.length>640||parts.length!=3||!RegExp(r'^[a-z][a-z0-9-]{1,62}$').hasMatch(parts[0])||
    !parts.skip(1).every((v)=>RegExp(r'^https://[a-z0-9.-]+(/[A-Za-z0-9_-]+)*$').hasMatch(v))){
    throw const AuthFailure('storage');
  }
  return scope;
}

class NppRouteMemory{
  const NppRouteMemory();
  static const channel=NativeChannel('vn.fbmn/npp');
  // The native bridge authenticates the v2 prefix before returning it.
  Future<String?> read()=>channel.invokeMethod<String>('readSelection');
  Future<void> write(String selection)=>channel.invokeMethod<void>('writeSelection',selection);
  Future<void> clear()=>channel.invokeMethod<void>('clearCode');
  // Native recovery fences interrupted resets and wipes every local Customer
  // session before allowing a new selection; no stored origin is contacted.
  Future<void> recover()=>channel.invokeMethod<void>('recoverSelection');
  Future<void> beginSwitch(String namespace)=>write('$_cleanupPrefix$namespace');
  Future<String?> initialLink()=>channel.invokeMethod<String>('takeLink');
  Future<String?> scan()=>channel.invokeMethod<String>('scan');
}

Future<NppRoute> resolveNpp(String code)async{
  final origin=CatalogImages.parseOrigin(const String.fromEnvironment('FBMN_RESOLVER_ORIGIN'));
  if(origin==null){throw const AuthFailure('not_configured',503);}
  final api=TandoAuthApi(origin:origin);
  try{
    final result=await api.call('/api/v1/resolve',method:'POST',body:{'code':code,'protocolVersion':1});
    final data=result.data['route'];
    if(data is! Map<String,dynamic>){throw const AuthFailure('invalid_npp_route');}
    return NppRoute.parse(data,code);
  }finally{api.close();}
}

/// Android Customer only; PWA/Admin retain their own immutable deployments.
class NppCustomerApp extends StatefulWidget{
  const NppCustomerApp({super.key,this.resolver=resolveNpp,this.memory=const NppRouteMemory(),
    this.apiFactory,this.storeFactory,this.cleanupStoreFactory,this.linkOrigin=const String.fromEnvironment('FBMN_LINK_ORIGIN')});
  final NppResolver resolver;
  final NppRouteMemory memory;
  final NppApiFactory? apiFactory;
  final NppStoreFactory? storeFactory;
  final SessionStore Function(String namespace)? cleanupStoreFactory;
  final String linkOrigin;
  @override
  State<NppCustomerApp> createState()=>_NppCustomerAppState();
}
class _NppCustomerAppState extends State<NppCustomerApp>{
  final input=TextEditingController();
  final navigator=GlobalKey<NavigatorState>();
  NppRoute? candidate,active;
  NppBoundApi? api;
  SessionStore? store;
  bool busy=false,restoreSelection=false,memoryReady=false,recoveryPrompt=false;
  String? error,pendingLink;
  _SavedSelection? savedSelection;
  int serial=0;
  final routes=<String,NppRoute>{};
  @override
  void initState(){
    super.initState();
    NppRouteMemory.channel.setMethodCallHandler((call)async{
      if(call.method!='link'||call.arguments is! String||!mounted){return;}
      final code=nppCode(call.arguments as String,linkOrigin:widget.linkOrigin);
      if(code==null){return;}
      if(active!=null){
        pendingLink=code;
        final context=navigator.currentContext;
        if(context!=null&&context.mounted){ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content:Text('Đã nhận lời mời. Chọn Đổi nơi đặt hàng để kiểm tra.')));}
      }else if(!busy&&memoryReady){
        restoreSelection=false;
        input.text=code;
        await lookup();
      }else{
        pendingLink=code;
      }
    });
    restore();
  }
  Future<void> restore()async{
    if(busy)return;
    final start=serial;
    setState((){busy=true;memoryReady=false;error=null;});
    String? raw,stored;
    try{
      stored=await widget.memory.read();
      final cleanup=stored==null?null:_cleanupNamespace(stored);
      if(cleanup!=null){
        // The saved namespace is used solely to delete local credentials.
        // Never construct a transport or send a credential to a saved origin.
        final oldStore=widget.cleanupStoreFactory?.call(cleanup)??AndroidSessionStore(namespace:cleanup);
        await oldStore.clear();
        await widget.memory.clear();
        stored=null;
      }
    }catch(_){
      if(mounted&&start==serial)setState(()=>error='Chưa thể khôi phục nơi đặt hàng an toàn. Hãy thử lại.');
      if(mounted&&start==serial)setState(()=>busy=false);
      return;
    }
    if(!mounted||start!=serial)return;
    try{raw=await widget.memory.initialLink();}catch(_){}
    if(!mounted||start!=serial)return;
    raw=pendingLink??raw;
    pendingLink=null;
    savedSelection=_SavedSelection.parse(stored);
    // A corrupt sealed record must not be interpreted as a new selection.
    if(stored!=null&&savedSelection==null){
      setState((){busy=false;error='Chưa thể khôi phục nơi đặt hàng an toàn. Hãy thử lại.';});
      return;
    }
    final trusted=savedSelection?.trustedRoute;
    setState((){busy=false;memoryReady=true;});
    if(trusted!=null){
      // An incoming invitation never silently switches a restored tenant or
      // abandons its session. The existing explicit switch wipes that scope.
      pendingLink=raw==null?null:nppCode(raw,linkOrigin:widget.linkOrigin);
      _openRoute(trusted);
      if(pendingLink!=null){
        WidgetsBinding.instance.addPostFrameCallback((_){
          if(!mounted)return;
          final context=navigator.currentContext;
          if(context!=null&&context.mounted){
            ScaffoldMessenger.maybeOf(context)?.showSnackBar(
              const SnackBar(content:Text('Đã nhận lời mời. Chọn Đổi nơi đặt hàng để kiểm tra.')));
          }
        });
      }
      return;
    }
    final selected=raw??savedSelection?.code;
    if(selected==null)return;
    restoreSelection=raw==null&&savedSelection!=null;
    input.text=selected;
    await lookup();
  }
  Future<void> requestRecovery(BuildContext dialogContext)async{
    if(busy||memoryReady||active!=null)return;
    final request=++serial;
    setState((){busy=true;recoveryPrompt=true;});
    final confirmed=await showDialog<bool>(context:dialogContext,builder:(context)=>AlertDialog(
      title:const Text('Khôi phục nơi đặt hàng?'),
      content:const Text('Ứng dụng sẽ xóa các phiên đăng nhập khách hàng đã lưu trên thiết bị này. '
        'Đơn hàng và tài khoản trên máy chủ không bị xóa. Bạn cần mã mời hợp lệ và đăng nhập lại.'),
      actions:[
        TextButton(onPressed:()=>Navigator.pop(context,false),child:const Text('Hủy')),
        FilledButton(onPressed:()=>Navigator.pop(context,true),child:const Text('Xóa phiên và khôi phục')),
      ],
    ));
    if(!mounted||request!=serial)return;
    setState((){recoveryPrompt=false;if(confirmed!=true)busy=false;});
    if(confirmed!=true)return;
    try{
      await widget.memory.recover();
      if(!mounted||request!=serial)return;
      PaintingBinding.instance.imageCache.clear();
      PaintingBinding.instance.imageCache.clearLiveImages();
      setState((){
        savedSelection=null;candidate=null;restoreSelection=false;
        input.clear();busy=false;memoryReady=false;error=null;
      });
      // Re-read the committed empty state before admitting any new invite.
      await restore();
    }catch(_){
      if(mounted&&request==serial){
        setState((){busy=false;memoryReady=false;error='Chưa hoàn tất khôi phục an toàn. Hãy thử lại.';});
      }
    }
  }
  @override
  void dispose(){
    serial++;
    NppRouteMemory.channel.setMethodCallHandler(null);
    api?.close();
    input.dispose();
    super.dispose();
  }
  Future<void> lookup()async{
    if(active!=null||busy||!memoryReady){return;}
    final code=nppCode(input.text,linkOrigin:widget.linkOrigin);
    if(code==null){setState(()=>error='Mã mời hoặc link mời không hợp lệ.');return;}
    final automatic=restoreSelection&&savedSelection?.code==code;
    final request=++serial;
    setState((){busy=true;candidate=null;error=null;});
    try{
      final route=await widget.resolver(code);
      if(!mounted||request!=serial){return;}
      if(route.code!=code||!route.usable(DateTime.now())||
        routes.values.any((old)=>old.id!=route.id&&
          (old.apiOrigin==route.apiOrigin||old.authOrigin==route.authOrigin||old.imageOrigin==route.imageOrigin))||
        (routes[route.id]?.revision??0)>route.revision){
        throw const AuthFailure('invalid_npp_route');
      }
      // Upgrade legacy comparison metadata only after a fresh trusted
      // lookup confirms exactly the same identity and nondecreasing revision.
      if(automatic&&savedSelection?.matches(route)==true&&pendingLink==null){
        await widget.memory.write(route.sealedSelection);
        if(!mounted||request!=serial)return;
        savedSelection=_SavedSelection.parse(route.sealedSelection);
        _openRoute(route);
      }else{
        setState(()=>candidate=route);
      }
    }catch(e){
      if(mounted&&request==serial)setState(()=>error=authMessage(e));
    }finally{
      if(mounted&&request==serial){
        setState(()=>busy=false);
        final queued=pendingLink;
        if(queued!=null&&active==null){restoreSelection=false;pendingLink=null;input.text=queued;await lookup();}
      }
    }
  }
  Future<void> scan()async{
    if(busy||!memoryReady){return;}
    setState((){busy=true;error=null;});
    String? raw;
    try{raw=await widget.memory.scan();}
    catch(_){if(mounted)setState(()=>error='Không quét được QR. Hãy nhập mã hoặc dán link mời.');}
    finally{if(mounted)setState(()=>busy=false);}
    if(!mounted||raw==null){return;}
    restoreSelection=false;
    input.text=raw;
    await lookup();
  }
  Future<void> confirm()async{
    final route=candidate;
    if(busy||!memoryReady||route==null){return;}
    if(!route.usable(DateTime.now())){setState((){candidate=null;error='Mã đã hết hạn. Tra cứu lại.';});return;}
    setState(()=>busy=true);
    try{
      await widget.memory.write(route.sealedSelection);
      if(!mounted){return;}
      savedSelection=_SavedSelection.parse(route.sealedSelection);
      _openRoute(route);
    }catch(e){if(mounted)setState((){busy=false;error=authMessage(e);});}
  }
  void _openRoute(NppRoute route){
    final next=NppBoundApi(route,widget.apiFactory?.call(route),confirmedBinding:true);
    final nextStore=widget.storeFactory?.call(route)??AndroidSessionStore(namespace:route.namespace);
    setState((){routes[route.id]=route;api=next;store=nextStore;active=route;candidate=null;busy=false;restoreSelection=false;});
  }
  Future<void> prepareChange() async {
    final route=active;
    if(route==null)throw const AuthFailure('storage');
    // Persist the exact old local namespace before any credential wipe. An
    // interrupted switch must finish that cleanup before restoring/selecting.
    await widget.memory.beginSwitch(route.namespace);
    savedSelection=null;
  }
  Future<void> change() async {
    serial++;
    api?.close();
    PaintingBinding.instance.imageCache.clear();
    PaintingBinding.instance.imageCache.clearLiveImages();
    setState((){
      api=null;store=null;active=null;candidate=null;savedSelection=null;restoreSelection=false;memoryReady=false;busy=true;error=null;
      input.clear();
    });
    try{
      // AuthGate has completed its fenced local wipe. Remove the recovery
      // record only now; failure leaves selection locked until restore retries.
      await widget.memory.clear();
    }catch(_){
      if(mounted)setState((){busy=false;error='Chưa thể hoàn tất đổi nơi đặt hàng. Hãy thử lại.';});
      return;
    }
    if(!mounted)return;
    setState((){
      memoryReady=true;busy=false;
      input.text=pendingLink??'';pendingLink=null;
    });
    if(input.text.isNotEmpty)await lookup();
  }
  @override
  Widget build(BuildContext context){
    final route=active;
    if(route!=null){return TandoApp(key:ValueKey(route.namespace),channel:AppChannel.customer,
      authApi:api,sessionStore:store,updatesEnabled:false,nppName:route.name,nppImageOrigin:route.imageOrigin,
      nppLogoKey:route.logoKey,navigatorKey:navigator,beforeChangeNpp:prepareChange,onChangeNpp:change);}
    return MaterialApp(debugShowCheckedModeBanner:false,title:'FBMN Order',
      theme:ThemeData(useMaterial3:true,colorScheme:ColorScheme.fromSeed(seedColor:const Color(0xFF7041B2))),
      home:Scaffold(appBar:AppBar(title:const Text('Nhập mã mời')),
        body:SafeArea(child:Center(child:SingleChildScrollView(padding:const EdgeInsets.all(20),
          child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:440),child:Column(
            crossAxisAlignment:CrossAxisAlignment.stretch,children:[
              const Center(child:TandoBrandLogo(admin:false,size:96)),
              const SizedBox(height:12),
              const Text('Nhập mã, dán link mời hoặc quét QR để bắt đầu đặt hàng.'),
              if(!memoryReady&&!busy)...[
                FilledButton(onPressed:restore,child:const Text('Thử lại')),
                Builder(builder:(context)=>OutlinedButton(
                  onPressed:()=>requestRecovery(context),child:const Text('Khôi phục nơi đặt hàng'))),
              ],
              TextField(controller:input,enabled:!busy&&memoryReady,maxLength:350,
                decoration:const InputDecoration(labelText:'Mã mời hoặc link mời'),onSubmitted:(_)=>lookup(),
                onChanged:(_){restoreSelection=false;if(candidate!=null||error!=null)setState((){candidate=null;error=null;});}),
              FilledButton(onPressed:busy||!memoryReady?null:lookup,child:const Text('Tiếp tục')),
              OutlinedButton.icon(onPressed:busy||!memoryReady?null:scan,icon:const Icon(Icons.qr_code_scanner),label:const Text('Quét QR')),
              if(busy&&!recoveryPrompt)const LinearProgressIndicator(),
              if(error!=null)Text(error!,style:const TextStyle(color:Colors.red)),
              if(candidate!=null)Card(child:Padding(padding:const EdgeInsets.all(16),child:Column(children:[
                CatalogImageScope(origin:candidate!.imageOrigin,
                  child:NppBrandLogo(logoKey:candidate!.logoKey,size:80)),
                Text(candidate!.name,style:const TextStyle(fontWeight:FontWeight.bold,fontSize:20)),
                Text('Mã mời: ${candidate!.code}'),
                FilledButton(onPressed:busy?null:confirm,child:const Text('Xác nhận')),
              ]))),
            ],
          ))))),
      ));
  }
}
