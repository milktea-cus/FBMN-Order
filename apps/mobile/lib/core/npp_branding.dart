import 'dart:async';
import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'brand_logo.dart';
import 'catalog_images.dart';
import 'ui_feedback.dart';

class NppBranding {
  const NppBranding(this.revision,this.shortName,this.logoKey);
  final int revision;
  final String shortName;
  final String? logoKey;
  static const empty=NppBranding(0,'',null);
  static NppBranding parse(Map<String,dynamic> data){
    final revision=data['revision'],name=data['shortName'],key=data['logoKey'];
    if(revision is! int||revision<0||revision>2147483647||name is! String||
        !validHeaderName(name)||!data.containsKey('logoKey')||(key!=null&&!CatalogImages.valid(key))){
      throw const AuthFailure('invalid_response');
    }
    return NppBranding(revision,name,key as String?);
  }
}
String normalizeHeaderName(String text)=>text.trim().replaceAll(RegExp(r'\s+'),' ');
bool validHeaderName(String text)=>text.length<=32&&
    !RegExp(r'[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]').hasMatch(text)&&
    normalizeHeaderName(text).split(' ').length<=4;

List<String> headerLines(String text){
  final words=normalizeHeaderName(text).split(' ');
  if(words.length<=2)return [words.join(' ')];
  return [words.take(2).join(' '),words.skip(2).take(2).join(' ')+(words.length>4?'…':'')];
}

class NppHeaderIdentity extends StatelessWidget {
  const NppHeaderIdentity({super.key,required this.name,this.logoKey});
  final String name;
  final String? logoKey;
  @override
  Widget build(BuildContext context)=>Semantics(label:name,child:Row(children:[
    SizedBox(width:34,height:34,child:ClipRRect(borderRadius:BorderRadius.circular(5),
      child:logoKey=='branding/fbmn-transparent-logo.webp'
        ?NppBrandLogo(logoKey:logoKey,size:34)
        :CatalogImages.valid(logoKey)?CatalogImage(imageKey:logoKey,size:34):
        ColoredBox(color:Theme.of(context).colorScheme.primaryContainer,
          child:const Icon(Icons.storefront_outlined,size:21)))),
    const SizedBox(width:4),
    Expanded(child:ExcludeSemantics(child:Column(mainAxisSize:MainAxisSize.min,
      crossAxisAlignment:CrossAxisAlignment.start,children:[
        for(final line in headerLines(name)) Text(line,maxLines:1,overflow:TextOverflow.ellipsis,
          textScaler:TextScaler.noScaling,style:const TextStyle(fontSize:11,height:1.15,fontWeight:FontWeight.w600)),
      ]))),
  ]));
}

/// Equal side slots keep the three 48dp action targets centered regardless of the NPP name.
class NppHeaderLayout extends StatelessWidget {
  const NppHeaderLayout({super.key,required this.name,this.logoKey,required this.actions,this.back});
  final String name;
  final String? logoKey;
  final List<Widget> actions;
  final VoidCallback? back;
  @override
  Widget build(BuildContext context)=>LayoutBuilder(builder:(context,box){
    // Flutter phones are normally >=320dp; retain a 48dp tap target at normal widths.
    final actionWidth=box.maxWidth>=304?48.0:44.0;
    return Row(children:[
      Expanded(child:back==null?NppHeaderIdentity(name:name,logoKey:logoKey):
        Align(alignment:Alignment.centerLeft,child:IconButton(tooltip:'Quay lại',onPressed:back,
          icon:const Icon(Icons.arrow_back)))),
      for(final action in actions) SizedBox(width:actionWidth,height:48,child:action),
      const Expanded(child:Align(alignment:Alignment.centerRight,
        child:TandoBrandLogo(admin:false,size:46,width:96))),
    ]);
  });
}

class CustomerNppHeader extends StatefulWidget{
  const CustomerNppHeader({super.key,required this.api,required this.token,
    this.fallbackName,this.fallbackLogo,required this.actions,required this.refreshSerial,
    required this.sessionError,this.back});
  final AuthApi api;
  final String token;
  final String? fallbackName,fallbackLogo;
  final List<Widget> actions;
  final int refreshSerial;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback? back;
  @override State<CustomerNppHeader> createState()=>_CustomerNppHeaderState();
}
class _CustomerNppHeaderState extends State<CustomerNppHeader> with WidgetsBindingObserver{
  NppBranding branding=NppBranding.empty;
  bool reading=false,again=false,backgrounded=false;
  int generation=0;
  @override void initState(){
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_){if(mounted)unawaited(load());});
  }
  @override void didUpdateWidget(CustomerNppHeader old){
    super.didUpdateWidget(old);
    if(!identical(old.api,widget.api)){
      generation++;branding=NppBranding.empty;reading=false;again=false;
      unawaited(load());
    }else if(old.refreshSerial!=widget.refreshSerial){
      unawaited(load());
    }
  }
  @override void didChangeAppLifecycleState(AppLifecycleState state){
    if(state==AppLifecycleState.paused||state==AppLifecycleState.hidden)backgrounded=true;
    if(state==AppLifecycleState.resumed&&backgrounded){backgrounded=false;unawaited(load());}
  }
  Future<void> load()async{
    if(!mounted||backgrounded)return;
    if(reading){again=true;return;}
    reading=true;again=false;final current=generation;
    try{
      final reply=await widget.api.call('/api/v1/me/npp-branding',token:widget.token);
      final value=NppBranding.parse(reply.data);
      if(mounted&&current==generation)setState(()=>branding=value);
    }catch(e){
      // Older backend or temporary outage: retain the same-instance last good
      // branding (or safe fallback). Never borrow branding from another NPP.
      if(mounted&&current==generation&&e is AuthFailure&&e.invalidSession)widget.sessionError(e);
    }finally{
      if(mounted&&current==generation){
        reading=false;
        if(again&&!backgrounded)unawaited(load());
      }
    }
  }
  @override void dispose(){
    generation++;WidgetsBinding.instance.removeObserver(this);super.dispose();
  }
  @override Widget build(BuildContext context){
    final raw=widget.fallbackName?.trim();
    final fallback=raw==null||raw.isEmpty||raw=='FBMN Order'?'Nhà phân phối':raw;
    return NppHeaderLayout(name:branding.shortName.isEmpty?fallback:branding.shortName,
      logoKey:branding.revision==0?widget.fallbackLogo:branding.logoKey,
      actions:widget.actions,back:widget.back);
  }
}

class NppBrandingSettings extends StatefulWidget {
  const NppBrandingSettings({super.key,required this.api,required this.token,required this.sessionError});
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  @override State<NppBrandingSettings> createState()=>_NppBrandingSettingsState();
}
class _NppBrandingSettingsState extends State<NppBrandingSettings>{
  static const path='/api/v1/admin/settings/npp-branding';
  final name=TextEditingController();
  String? logo,error;
  int revision=0;
  bool busy=false,loaded=false;
  @override void initState(){super.initState();load();}
  @override void dispose(){name.dispose();super.dispose();}
  void failed(Object e){
    if(!mounted)return;
    setState(()=>error=e is AuthFailure&&e.code=='branding_revision_conflict'
      ?'Cấu hình đã thay đổi. Tải lại trước khi lưu.':authMessage(e));
    if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
  }
  Future<void> load()async{
    if(busy)return;
    setState((){busy=true;error=null;});
    try{
      final value=NppBranding.parse((await widget.api.call(path,token:widget.token)).data);
      if(mounted)setState((){revision=value.revision;name.text=value.shortName;logo=value.logoKey;loaded=true;});
    }catch(e){failed(e);}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> pick()async{
    if(busy||!loaded)return;
    setState((){busy=true;error=null;});
    try{
      final key=await CatalogImages.pickLogoAndUpload(widget.api,widget.token);
      if(mounted&&key!=null)setState(()=>logo=key);
    }catch(e){failed(e);}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> save()async{
    if(busy||!loaded||!validHeaderName(name.text))return;
    setState((){busy=true;error=null;});
    try{
      final reply=await widget.api.call(path,method:'PUT',token:widget.token,
        body:{'revision':revision,'shortName':normalizeHeaderName(name.text),'logoKey':logo});
      final value=NppBranding.parse(reply.data);
      if(mounted){
        setState((){revision=value.revision;name.text=value.shortName;logo=value.logoKey;});
        tandoToast(context,'Đã lưu nhận diện nhà phân phối.');
      }
    }catch(e){failed(e);}
    finally{if(mounted)setState(()=>busy=false);}
  }
  @override Widget build(BuildContext context){
    final normalized=normalizeHeaderName(name.text),valid=validHeaderName(name.text);
    return Scaffold(appBar:AppBar(title:const Text('Nhận diện nhà phân phối')),
      body:ListView(padding:const EdgeInsets.all(12),children:[
        const Text('Logo NPP và tên ngắn trên thanh menu app khách. Logo FBMN bên phải luôn cố định.'),
        const SizedBox(height:12),
        if(error!=null)Text(error!,style:TextStyle(color:Theme.of(context).colorScheme.error)),
        if(busy)const LinearProgressIndicator(),
        if(loaded)...[
          Row(children:[
            NppHeaderIdentityPreview(logoKey:logo),
            const SizedBox(width:12),
            Expanded(child:OutlinedButton.icon(onPressed:busy?null:pick,
              icon:const Icon(Icons.add_photo_alternate_outlined),label:const Text('Chọn logo vuông'))),
            IconButton(tooltip:'Bỏ logo',onPressed:busy||logo==null?null:()=>setState(()=>logo=null),
              icon:const Icon(Icons.delete_outline)),
          ]),
          const SizedBox(height:12),
          TextField(controller:name,enabled:!busy,maxLength:32,onChanged:(_)=>setState((){}),
            decoration:InputDecoration(labelText:'Tên hiển thị ngắn',
              helperText:'Tối đa 4 từ, 2 từ mỗi dòng. Để trống dùng tên mặc định.',
              errorText:valid?null:'Tên ngắn không hợp lệ')),
          const SizedBox(height:12),
          const Text('Xem trước trên app khách'),
          const SizedBox(height:8),
          SizedBox(height:56,child:ColoredBox(color:Theme.of(context).colorScheme.surfaceContainer,
            child:Padding(padding:const EdgeInsets.symmetric(horizontal:4),child:NppHeaderLayout(
              name:normalized.isEmpty?'Nhà phân phối':normalized,logoKey:logo,actions:const [
                Icon(Icons.notifications_none),Icon(Icons.phone_outlined),Icon(Icons.shopping_cart_outlined),
              ])))),
          const SizedBox(height:16),
          FilledButton(onPressed:busy||!valid?null:save,child:const Text('Lưu nhận diện')),
        ],
        TextButton(onPressed:busy?null:load,child:const Text('Tải lại cấu hình')),
      ]));
  }
}
class NppHeaderIdentityPreview extends StatelessWidget{
  const NppHeaderIdentityPreview({super.key,this.logoKey});
  final String? logoKey;
  @override Widget build(BuildContext context)=>CatalogImage(imageKey:logoKey,size:64);
}
