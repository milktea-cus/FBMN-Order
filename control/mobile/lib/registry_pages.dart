import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'control_api.dart';
import 'native_tools.dart';
import 'ui.dart';
import 'update_page.dart';

const fieldLabels=<String,String>{
  'displayName':'Tên NPP','repoFullName':'GitHub repository','repoId':'Repository ID','repoOwnerId':'Repository Owner ID',
  'releaseIssue':'Issue phát hành','apiOrigin':'Backend API origin','prismaProjectId':'Prisma project ID','prismaServiceId':'Prisma service ID',
  'tursoUrl':'Turso endpoint (không token)','databaseProjectId':'Database project ID','databaseId':'Database ID',
  'cloudflareAccountId':'Cloudflare account ID','pagesProject':'Pages project','pagesOrigin':'Customer PWA origin',
  'imageWorker':'Worker ảnh','imageBucket':'Bucket ảnh','imageOrigin':'Image origin','releaseWorker':'Worker APK',
  'releaseBucket':'Bucket APK','releaseOrigin':'Admin release origin','neonProjectId':'Neon project ID','neonAuthUrl':'Neon Auth URL',
  'firebaseAdminProjectId':'Firebase Admin project ID','firebaseAdminAppId':'Firebase Admin app ID',
  'adminApplicationId':'Admin package ID','adminSignerSha256':'Admin signer SHA-256','adminVersion':'Phiên bản Admin',
  'backupReference':'Mã bản sao lưu','backupStatus':'Trạng thái backup','backupAt':'Thời điểm backup',
};
const requiredInventory=['displayName','repoFullName','repoId','repoOwnerId','releaseIssue','apiOrigin','prismaProjectId','prismaServiceId',
  'tursoUrl','databaseProjectId','databaseId','cloudflareAccountId','pagesProject','pagesOrigin','imageWorker','imageBucket','imageOrigin',
  'releaseWorker','releaseBucket','releaseOrigin','neonProjectId','neonAuthUrl','firebaseAdminProjectId','firebaseAdminAppId','adminApplicationId','adminSignerSha256'];
const commandsVi={'PAUSE':'Tạm dừng NPP','RESUME':'Mở lại NPP','OWNER_LOCK':'Khóa Owner','OWNER_UNLOCK':'Mở khóa Owner',
  'OWNER_INVITE':'Mời Owner','OWNER_REPLACE':'Chuyển Owner'};
String stateLabel(Object? state)=>switch(state){
  'ONLINE'=>'Trực tuyến','OFFLINE'=>'Ngoại tuyến — chưa biết trạng thái mới nhất','UNPAIRED'=>'Chưa ghép nối',
  'PENDING'=>'Đang chờ','ACTIVE'=>'Hoạt động','REVOKED'=>'Đã thu hồi','APPLIED'=>'Đã ACK','FAILED'=>'Thất bại',
  _=>display(state),
};
String pauseLabel(Object? v)=>v==true?'Tạm dừng':v==false?'Đang mở':'Chưa biết';

class RegistryHome extends StatefulWidget{
  const RegistryHome({super.key,required this.session,required this.onInvalid,required this.onLogout});
  final ControlSession session;
  final VoidCallback onInvalid;
  final Future<void> Function() onLogout;
  @override State<RegistryHome> createState()=>_RegistryHomeState();
}
class _RegistryHomeState extends State<RegistryHome>{
  final query=TextEditingController();
  List<Json> rows=[];
  String filter='ALL';
  int offset=0,total=0,tab=0,serial=0;
  bool busy=false;
  String? error;
  @override void initState(){super.initState();unawaited(load());}
  @override void dispose(){serial++;query.dispose();super.dispose();}
  Future<void> load({int? page})async{
    final id=++serial,start=page??offset;
    setState((){busy=true;error=null;});
    try{
      final r=await widget.session.call('list',{'query':query.text.trim(),'offset':start,'filter':filter});
      final list=jsonRows(r['instances']);
      if(r['total'] is! int)throw const ControlFailure('invalid_response');
      if(!mounted||id!=serial)return;
      setState((){rows=list;offset=start;total=r['total'] as int;});
    }catch(e){
      if(mounted&&id==serial){
        setState(()=>error=failureMessage(e));widget.onInvalid();
      }
    }finally{if(mounted&&id==serial)setState(()=>busy=false);}
  }
  Future<void> open(Json n)async{
    final id=n['id'];
    if(id is! String)return;
    await Navigator.of(context).push(MaterialPageRoute<void>(builder:(_)=>DetailPage(session:widget.session,instanceId:id,onInvalid:widget.onInvalid)));
    if(mounted&&widget.session.authenticated)await load();
  }
  Future<void> create()async{
    final made=await Navigator.of(context).push<String>(MaterialPageRoute(builder:(_)=>CreatePage(session:widget.session,onInvalid:widget.onInvalid)));
    if(!mounted||!widget.session.authenticated)return;
    await load(page:0);
    if(made!=null&&mounted)await open({'id':made});
  }
  @override Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(title:Row(children:[Image.asset('assets/branding/fbmn-transparent-logo.webp',height:34),const SizedBox(width:10),const Text('FBMN Control')]),
      actions:[IconButton(tooltip:'Tải lại',onPressed:busy?null:()=>load(),icon:const Icon(Icons.refresh))]),
    bottomNavigationBar:SafeArea(child:Padding(padding:const EdgeInsets.fromLTRB(12,4,12,8),child:Glass(child:NavigationBar(
      backgroundColor:Colors.transparent,selectedIndex:tab,onDestinationSelected:(v)=>setState(()=>tab=v),
      destinations:const [NavigationDestination(icon:Icon(Icons.apartment),label:'Nhà phân phối'),NavigationDestination(icon:Icon(Icons.admin_panel_settings),label:'Nền tảng')])))),
    floatingActionButton:tab==0?FloatingActionButton.extended(onPressed:busy?null:create,icon:const Icon(Icons.add),label:const Text('Thêm NPP')):null,
    body:tab==1?ListView(padding:const EdgeInsets.all(16),children:[
      Section('Super Admin',[InfoRow('Tài khoản',widget.session.email),const InfoRow('Ứng dụng','vn.fbmn.control'),
        const Text('Control không truy cập đơn hàng, khách hàng hoặc DB nghiệp vụ của NPP.'),
        OutlinedButton.icon(onPressed:widget.onLogout,icon:const Icon(Icons.logout),label:const Text('Đăng xuất'))]),
      Section('Customer dùng chung',[const InfoRow('Package Android','vn.fbmn.order'),
        const Text('Listing Google Play, signer, Firebase và origin nền tảng sẽ được xác nhận ở bước cấu hình hạ tầng. Chưa phát hành.')]),
      Section('Phát hành Control',[ListTile(contentPadding:EdgeInsets.zero,title:const Text('Kiểm tra cập nhật APK'),trailing:const Icon(Icons.chevron_right),
        onTap:()=>Navigator.of(context).push(MaterialPageRoute<void>(builder:(_)=>const UpdatePage())))]),
    ]):RefreshIndicator(onRefresh:()=>load(),child:ListView(padding:const EdgeInsets.fromLTRB(16,8,16,100),children:[
      Glass(child:Padding(padding:const EdgeInsets.all(16),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Text('Nhà phân phối',style:Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight:FontWeight.bold,color:purple)),
        Text('$total hồ sơ theo bộ lọc'),const SizedBox(height:12),
        TextField(controller:query,textInputAction:TextInputAction.search,onSubmitted:(_)=>load(page:0),
          decoration:InputDecoration(labelText:'Tên, ID, mã định tuyến hoặc phiên bản',suffixIcon:IconButton(onPressed:()=>load(page:0),icon:const Icon(Icons.search)))),
        const SizedBox(height:8),Wrap(spacing:6,children:[
          for(final item in const {'ALL':'Tất cả','ONLINE':'Online','OFFLINE':'Offline','UNPAIRED':'Chưa ghép','PAUSED':'Tạm dừng'}.entries)
            FilterChip(label:Text(item.value),selected:filter==item.key,onSelected:busy?null:(_){setState(()=>filter=item.key);unawaited(load(page:0));}),
        ]),
      ]))),
      if(busy)const LinearProgressIndicator(),
      if(error!=null)Section('Không tải được dữ liệu',[Text(error!),TextButton(onPressed:busy?null:()=>load(),child:const Text('Tải lại'))]),
      if(!busy&&error==null&&rows.isEmpty)const Padding(padding:EdgeInsets.all(24),child:Center(child:Text('Chưa có NPP phù hợp.'))),
      for(final n in rows)Card(child:ListTile(contentPadding:const EdgeInsets.symmetric(horizontal:16,vertical:10),
        leading:CircleAvatar(backgroundColor:const Color(0xffeee7fa),child:Icon(Icons.storefront,color:purple)),
        title:Text(display(jsonMap(n['inventory'])['displayName']),style:const TextStyle(fontWeight:FontWeight.bold)),
        subtitle:Text('${display(n['id'])} • ${stateLabel(n['connection'])}\n${n['connection']=='ONLINE'?pauseLabel(n['actualPaused']):'Trạng thái thực tế chưa xác nhận'}'),
        trailing:const Icon(Icons.chevron_right),onTap:busy?null:()=>open(n))),
      if(total>50)Row(mainAxisAlignment:MainAxisAlignment.spaceBetween,children:[
        TextButton(onPressed:busy||offset==0?null:()=>load(page:offset-50),child:const Text('Trang trước')),
        Text('Trang ${offset~/50+1}'),
        TextButton(onPressed:busy||offset+50>=total?null:()=>load(page:offset+50),child:const Text('Trang sau')),
      ]),
    ])));
}

class CreatePage extends StatefulWidget{
  const CreatePage({super.key,required this.session,required this.onInvalid});
  final ControlSession session;
  final VoidCallback onInvalid;
  @override State<CreatePage> createState()=>_CreatePageState();
}
class _CreatePageState extends State<CreatePage>{
  final form=GlobalKey<FormState>();
  final fields={for(final k in ['instanceId',...requiredInventory,'verificationRef','logoKey','contact']) k:TextEditingController()};
  bool verified=false,busy=false;
  String? error;
  @override void dispose(){for(final c in fields.values){c.dispose();}super.dispose();}
  Widget field(String k,String label,{bool optional=false})=>Padding(padding:const EdgeInsets.only(bottom:12),child:TextFormField(
    controller:fields[k],enabled:!busy,autocorrect:false,keyboardType:['repoId','repoOwnerId','releaseIssue'].contains(k)?TextInputType.number:TextInputType.text,
    decoration:InputDecoration(labelText:label),
    validator:(v){
      if(optional)return null;
      if(v==null||v.trim().isEmpty)return 'Bắt buộc';
      if(['repoId','repoOwnerId','releaseIssue'].contains(k)&&(int.tryParse(v.trim())??0)<=0)return 'ID phải là số nguyên dương';
      return null;
    }));
  Future<void> submit()async{
    if(busy||!verified||form.currentState?.validate()!=true)return;
    setState((){busy=true;error=null;});
    try{
      final inv=<String,dynamic>{for(final k in requiredInventory)k:['repoId','repoOwnerId','releaseIssue'].contains(k)?int.parse(fields[k]!.text.trim()):fields[k]!.text.trim()};
      final id=fields['instanceId']!.text.trim(),ref=fields['verificationRef']!.text.trim(),logo=fields['logoKey']!.text.trim(),contact=fields['contact']!.text.trim();
      if(!await confirm(context,'Tạo hồ sơ NPP độc lập','Chỉ tạo registry và mã định tuyến PENDING. Không tạo repo, DB, tài khoản hay kích hoạt NPP.'))return;
      if(!mounted||!await ensureFresh(context,widget.session)||!mounted)return;
      final r=await widget.session.call('create',{'instanceId':id,'inventory':inv,'verificationRef':ref,'logoKey':logo.isEmpty?null:logo,'contact':contact.isEmpty?null:contact});
      if(!mounted)return;
      if(r['id']!=id)throw const ControlFailure('invalid_response');
      Navigator.pop(context,id);
    }catch(e){if(mounted){setState(()=>error=failureMessage(e));widget.onInvalid();}}
    finally{if(mounted)setState(()=>busy=false);}
  }
  @override Widget build(BuildContext context)=>Scaffold(appBar:AppBar(title:const Text('Tạo hồ sơ NPP')),body:Form(key:form,child:ListView(padding:const EdgeInsets.all(16),children:[
    const Text('Chỉ nhập metadata đã xác minh. Không nhập mật khẩu, token, private key hay chuỗi kết nối kèm secret. ID và đích hạ tầng không thể đổi tùy ý.'),
    const SizedBox(height:16),field('instanceId','ID NPP bất biến (ví dụ fbmn-mien-nam)'),
    for(final k in requiredInventory)field(k,fieldLabels[k]??k),
    field('logoKey','Đường dẫn ảnh logo công khai',optional:true),field('contact','Liên hệ',optional:true),
    field('verificationRef','Mã bằng chứng xác minh manifest'),
    CheckboxListTile(contentPadding:EdgeInsets.zero,value:verified,onChanged:busy?null:(v)=>setState(()=>verified=v==true),
      title:const Text('Đã đối chiếu độc lập repo, provider, DB, auth, Cloudflare, Firebase và signer.')),
    if(error!=null)Text(error!),
    FilledButton(onPressed:busy||!verified?null:submit,child:Text(busy?'Đang xử lý…':'Tạo hồ sơ PENDING')),
  ])));
}

class DetailPage extends StatefulWidget{
  const DetailPage({super.key,required this.session,required this.instanceId,required this.onInvalid});
  final ControlSession session;
  final String instanceId;
  final VoidCallback onInvalid;
  @override State<DetailPage> createState()=>_DetailPageState();
}
class _DetailPageState extends State<DetailPage>{
  Json? n;
  bool busy=false,loading=true,uncertain=false;
  String? error;
  int tab=0,detailSerial=0;
  static const tabs=['Tổng quan','Owner','Định tuyến','Hạ tầng','Phát hành','Backup & log'];
  static const tools=NativeTools();
  static const linkOrigin=String.fromEnvironment('FBMN_LINK_ORIGIN');
  @override void initState(){super.initState();unawaited(load());}
  Future<void> load()async{
    final serial=++detailSerial;
    setState((){loading=true;error=null;});
    try{
      final result=await widget.session.call('detail',{'instanceId':widget.instanceId});
      if(result['id']!=widget.instanceId)throw const ControlFailure('invalid_response');
      if(mounted&&serial==detailSerial)setState((){n=result;uncertain=false;});
    }catch(e){if(mounted&&serial==detailSerial){setState(()=>error=failureMessage(e));widget.onInvalid();}}
    finally{if(mounted&&serial==detailSerial)setState(()=>loading=false);}
  }
  bool get enabled=>!busy&&!loading&&!uncertain&&error==null;
  Future<void> mutate(String action,Json body,String title,String explanation,{bool pair=false})async{
    if(!enabled)return;
    setState(()=>busy=true);
    var dispatched=false;
    try{
      if(!await confirm(context,title,explanation))return;
      if(!mounted||!await ensureFresh(context,widget.session)||!mounted)return;
      dispatched=true;
      final r=await widget.session.call(action,{'instanceId':widget.instanceId,...body});
      if(!mounted)return;
      if(pair){
        final secret=r['enrollmentSecret'];
        if(secret is! String||!RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(secret))throw const ControlFailure('invalid_response');
        await showDialog<void>(context:context,builder:(c)=>AlertDialog(
          title:const Text('Mã ghép nối dùng một lần'),
          content:Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.start,children:[
            const Text('Chỉ chuyển mã qua cấu hình bí mật của đúng backend NPP. Không đưa vào QR, Issue hoặc tin nhắn công khai.'),
            const SizedBox(height:12),Text(secret,style:const TextStyle(fontFamily:'monospace')),
            OutlinedButton(onPressed:()async{
              try{await tools.copyPairing(secret);if(c.mounted)message(c,'Đã sao chép mã nhạy cảm. Chỉ dán vào secret của NPP.');}
              catch(e){if(c.mounted)message(c,failureMessage(e));}
            },child:const Text('Sao chép mã bí mật')),
            Text('Hết hạn: ${display(r['expiresAt'])}'),
          ]),actions:[FilledButton(onPressed:()=>Navigator.pop(c),child:const Text('Đã ghi nhận'))]));
      }else{
        message(context,action=='command'?'Đã gửi lệnh. Chờ ACK và heartbeat, chưa coi là đã áp dụng.':'Đã nhận phản hồi. Đang tải lại hồ sơ.');
      }
      if(mounted)await load();
    }catch(e){
      if(mounted){
        setState((){error=failureMessage(e);uncertain=dispatched;});
        widget.onInvalid();
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> command(String type,Json payload)=>mutate('command',{'command':{'type':type,'payload':payload}},commandsVi[type]??type,
    'Lệnh gửi đến đúng NPP ${widget.instanceId}. Chỉ xác nhận kết quả khi có ACK và heartbeat. Không gửi lại mù nếu mất kết nối.');
  Future<void> ownerInput(bool existing)async{
    if(!enabled)return;
    final owner=n?['owner'];
    final data=await showDialog<Json>(context:context,builder:(_)=>OwnerDialog(existing:existing));
    if(!mounted||data==null||!enabled)return;
    if(existing){
      await mutate('attest-initial-owner',data,'Xác nhận Owner hiện hữu','Chỉ dành cho NPP đang tạm dừng, chưa có heartbeat đầu tiên. Đã kiểm tra Owner và Neon identity ở đúng NPP.');
    }else{
      await command(owner==null?'OWNER_INVITE':'OWNER_REPLACE',{'expectedOwnerId':owner==null?null:jsonMap(owner)['id'],...data});
    }
  }
  Future<void> external(String url)async{
    try{await tools.open(url);}catch(e){if(mounted)message(context,failureMessage(e));}
  }
  Future<void> copy(String s)async{await Clipboard.setData(ClipboardData(text:s));if(mounted)message(context,'Đã sao chép');}
  Future<void> qr(String link)async{
    try{
      final bytes=await tools.qr(link);
      if(bytes==null||!mounted)return;
      await showDialog<void>(context:context,builder:(c)=>AlertDialog(title:const Text('QR mời Customer'),content:Column(mainAxisSize:MainAxisSize.min,children:[
        Image.memory(bytes,width:240,height:240),const SizedBox(height:8),SelectableText(link),
      ]),actions:[TextButton(onPressed:()=>Navigator.pop(c),child:const Text('Đóng')),
        FilledButton(onPressed:()async{try{await tools.shareQr(link);}catch(e){if(c.mounted)message(c,failureMessage(e));}},child:const Text('Chia sẻ PNG'))]));
    }catch(e){if(mounted)message(context,failureMessage(e));}
  }
  Widget action(String title,VoidCallback fn,{bool allow=true})=>OutlinedButton(onPressed:enabled&&allow?fn:null,child:Text(title));
  List<Widget> content(Json data){
    final inv=jsonMap(data['inventory']),obs=data['observed']==null?<String,dynamic>{}:jsonMap(data['observed']);
    final owner=data['owner']==null?null:jsonMap(data['owner']);
    final online=data['connection']=='ONLINE',reconciled=data['cursor']==data['heartbeatCursor'];
    final commands=jsonRows(data['commands']),pending=commands.any((c)=>c['status']=='PENDING');
    final routes=jsonRows(data['routes']),latest=routes.isEmpty?null:routes.first;
    final canCommand=data['enrolled']==true&&data['heartbeat']!=null&&reconciled&&!pending;
    switch(tab){
      case 0:
        final verification=jsonMap(data['verification']);
        return [
          Section('Tình trạng NPP',[InfoRow('Tên',inv['displayName']),InfoRow('ID',data['id']),InfoRow('Kết nối',stateLabel(data['connection'])),
            InfoRow('Heartbeat cuối',data['heartbeat']),InfoRow('Mong muốn',pauseLabel(data['desiredPaused'])),
            InfoRow('Thực tế',online?pauseLabel(data['actualPaused']):'Chưa biết; lần cuối: ${pauseLabel(data['actualPaused'])}'),
            InfoRow('Đồng bộ lệnh',reconciled&&!pending?'Đã đối chiếu':'Đang chờ ACK / heartbeat'),
            if(data['enrolled']!=true)action('Cấp mã ghép nối',()=>mutate('pair',{},'Cấp mã ghép nối','Mã dùng một lần, hiệu lực 10 phút; mã trước sẽ không còn hiệu lực.',pair:true)),
            action('Tạm dừng NPP',()=>command('PAUSE',{'expectedAccessRevision':data['accessRevision']}),allow:canCommand),
            action('Mở lại NPP',()=>command('RESUME',{'expectedAccessRevision':data['accessRevision']}),allow:canCommand&&online&&owner?['active']==true&&data['pendingOwner']==null),
          ]),
          Section('Nguồn xác minh',[InfoRow('Nguồn',verification['source']),InfoRow('Thời điểm',verification['at']),InfoRow('Bằng chứng',verification['evidence']),
            const Text('Xác nhận của quản trị viên, không phải tự động đối chiếu provider.'),InfoRow('Liên hệ',data['contact']),
            InfoRow('Logo',data['logoKey']),InfoRow('Credential ID',data['credentialId']),InfoRow('Credential generation',data['generation'])]),
        ];
      case 1:
        return [Section('Owner & quyền truy cập',[
          InfoRow('Owner ID',owner?['id']),InfoRow('Email',owner?['email']),
          InfoRow('Trạng thái thực tế',!online?'Chưa biết':owner==null?'Chưa có Owner':owner['active']==true?'Đang mở':'Đã khóa'),
          if(data['pendingOwner']!=null)...[const Text('Đang chờ Owner xác nhận bằng đăng nhập Neon mới.'),InfoRow('Hết hạn',jsonMap(data['pendingOwner'])['expiresAt'])],
          if(data['initialOwnerAttestation']!=null)InfoRow('Xác nhận Owner hiện hữu hết hạn',jsonMap(data['initialOwnerAttestation'])['expiresAt']),
          if(data['heartbeat']==null)action('Xác nhận Owner hiện hữu',()=>ownerInput(true)),
          action(owner==null?'Mời Owner':'Đổi Owner',()=>ownerInput(false),allow:canCommand&&online&&data['pendingOwner']==null),
          if(owner!=null)...[
            action('Khóa Owner',()=>command('OWNER_LOCK',{'expectedOwnerId':owner['id']}),allow:canCommand),
            action('Mở khóa Owner',()=>command('OWNER_UNLOCK',{'expectedOwnerId':owner['id']}),allow:canCommand&&online),
          ],
          const Text('Mất phản hồi đổi Owner: không gửi lại mù. Đăng nhập Admin mới và kiểm tra Owner thực tế qua heartbeat.'),
        ])];
      case 2:
        final link=latest==null?null:inviteLink(latest,linkOrigin);
        final share=link!=null&&data['actualPaused']==false&&data['desiredPaused']==false;
        return [Section('Mã định tuyến Customer',[
          InfoRow('Mã hiện tại',latest?['code']),InfoRow('Trạng thái',stateLabel(latest?['state'])),InfoRow('Revision',latest?['revision']),
          if(link!=null&&share)...[
            InfoRow('Link mời',link),action('Sao chép mã',()=>copy(display(latest!['code']))),
            action('Sao chép link',()=>copy(link)),action('Hiển thị / chia sẻ QR',()=>qr(link)),
          ]else const Text('QR chỉ được chia sẻ khi route ACTIVE, NPP không tạm dừng và link khớp origin tin cậy của nền tảng.'),
          action('Kích hoạt mã',()=>mutate('route',{'action':'ACTIVATE','expectedRevision':latest?['revision'],'expectedCode':latest?['code'],'expectedState':latest?['state']},'Kích hoạt mã','Máy chủ kiểm tra Owner, RESUME, ACK, heartbeat và manifest.'),allow:latest?['state']=='PENDING'&&online&&canCommand),
          action('Đổi mã',()=>mutate('route',{'action':'ROTATE','expectedRevision':latest?['revision'],'expectedCode':latest?['code'],'expectedState':latest?['state']},'Đổi mã định tuyến','Mã cũ bị thu hồi vĩnh viễn. Mã mới ở trạng thái PENDING.')),
          action('Thu hồi mã',()=>mutate('route',{'action':'REVOKE','expectedRevision':latest?['revision'],'expectedCode':latest?['code'],'expectedState':latest?['state']},'Thu hồi mã','Mã cũ không dùng lại được. Customer đã lưu route có thể còn TTL; khóa nghiệp vụ thực tế tại NPP bằng PAUSE.'),allow:latest!=null&&latest['state']!='REVOKED'),
        ]),Section('Lịch sử mã',[for(final r in routes)InfoRow(stateLabel(r['state']),r['code'])])];
      case 3:
        final console=jsonMap(data['console']);
        return [Section('Manifest đã xác minh',[
          for(final k in requiredInventory.where((k)=>!['adminApplicationId','adminSignerSha256'].contains(k)))InfoRow(fieldLabels[k]??k,inv[k]),
        ]),Section('Console / dịch vụ',[
          for(final item in console.entries)ListTile(contentPadding:EdgeInsets.zero,title:Text(item.key),subtitle:Text(display(item.value)),
            trailing:const Icon(Icons.open_in_new),onTap:item.value is String&&safeHttps(item.value as String)!=null?()=>external(item.value as String):null),
          for(final k in ['apiOrigin','pagesOrigin','releaseOrigin'])ListTile(contentPadding:EdgeInsets.zero,title:Text(fieldLabels[k]??k),
            subtitle:Text(display(inv[k])),trailing:const Icon(Icons.open_in_new),onTap:inv[k] is String&&safeHttps(inv[k] as String)!=null?()=>external(inv[k] as String):null),
        ]),Section('Metadata Connector báo về',[
          if(obs.isEmpty)const Text('Chưa có heartbeat.'),
          for(final item in obs.entries)InfoRow(fieldLabels[item.key]??item.key,item.value),
        ])];
      case 4:
        return [Section('Admin APK của NPP',[
          InfoRow('Package',inv['adminApplicationId']),InfoRow('Signer SHA-256',inv['adminSignerSha256']),InfoRow('Phiên bản quan sát',obs['adminVersion']),
          InfoRow('Release origin',inv['releaseOrigin']),
          const Text('Chưa xác nhận bản phát hành thực tế. Không hiển thị link APK suy đoán; mở release origin/console để kiểm tra.'),
        ]),Section('Backend / giao thức',[InfoRow('Build SHA',data['buildSha']),const InfoRow('Giao thức hỗ trợ','v1'),InfoRow('Repo',inv['repoFullName']),InfoRow('Issue',inv['releaseIssue'])])];
      default:
        return [Section('Sao lưu NPP',[InfoRow('Trạng thái báo về',obs['backupStatus']),InfoRow('Thời điểm',obs['backupAt']),InfoRow('Mã tham chiếu',obs['backupReference']),
          const Text('Backup do hạ tầng NPP thực hiện; Control chỉ lưu metadata, không truy cập DB nghiệp vụ.')]),
          Section('Lịch sử lệnh (100 gần nhất)',[if(commands.isEmpty)const Text('Chưa có lệnh.'),
            for(final c in commands)Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
              InfoRow(commandsVi[c['type']]??display(c['type']),'${stateLabel(c['status'])} • revision ${display(c['revision'])}'),
              InfoRow('Command ID',c['commandId']),InfoRow('ACK',c['ackAt']),if(c['errorCode']!=null)InfoRow('Lỗi',c['errorCode']),const Divider(),
            ])]),
          Section('Audit (100 gần nhất)',[for(final a in jsonRows(data['audit']))Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
            InfoRow(display(a['kind']),a['createdAt']),InfoRow('Actor',a['actor']),const Divider(),
          ])]),
        ];
    }
  }
  @override Widget build(BuildContext context)=>Scaffold(appBar:AppBar(title:Text(widget.instanceId),actions:[
    IconButton(onPressed:busy||loading?null:load,icon:const Icon(Icons.refresh),tooltip:'Tải lại'),
  ]),body:Column(children:[
    Padding(padding:const EdgeInsets.symmetric(horizontal:12),child:Glass(child:SingleChildScrollView(scrollDirection:Axis.horizontal,
      padding:const EdgeInsets.all(8),child:Row(children:[for(var i=0;i<tabs.length;i++)Padding(padding:const EdgeInsets.only(right:6),
        child:ChoiceChip(label:Text(tabs[i]),selected:tab==i,onSelected:(_)=>setState(()=>tab=i)))])))),
    if(loading||busy)const LinearProgressIndicator(),
    if(error!=null)Padding(padding:const EdgeInsets.all(12),child:Text(error!,style:TextStyle(color:Theme.of(context).colorScheme.error))),
    if(uncertain)const Padding(padding:EdgeInsets.all(12),child:Text('Kết quả chưa xác định. Bấm tải lại trước khi thực hiện lệnh khác.')),
    Expanded(child:n==null?const Center(child:Text('Chưa có hồ sơ được xác nhận.')):RefreshIndicator(onRefresh:busy||loading?()async{}:load,
      child:ListView(padding:const EdgeInsets.all(12),children:content(n!)))),
  ]));
}
class OwnerDialog extends StatefulWidget{
  const OwnerDialog({super.key,required this.existing});
  final bool existing;
  @override State<OwnerDialog> createState()=>_OwnerDialogState();
}
class _OwnerDialogState extends State<OwnerDialog>{
  final email=TextEditingController(),id=TextEditingController(),proof=TextEditingController();
  bool active=true,verified=false;
  @override void dispose(){email.dispose();id.dispose();proof.dispose();super.dispose();}
  @override Widget build(BuildContext context)=>AlertDialog(title:Text(widget.existing?'Owner hiện hữu':'Owner đã xác minh'),
    content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      TextField(controller:email,keyboardType:TextInputType.emailAddress,decoration:const InputDecoration(labelText:'Email đã xác minh')),
      const SizedBox(height:8),TextField(controller:id,decoration:InputDecoration(labelText:widget.existing?'Local Owner ID':'Neon subject chính xác')),
      const SizedBox(height:8),TextField(controller:proof,decoration:const InputDecoration(labelText:'Mã bằng chứng xác minh')),
      if(widget.existing)SwitchListTile(value:active,onChanged:(v)=>setState(()=>active=v),title:const Text('Owner đang mở')),
      CheckboxListTile(value:verified,onChanged:(v)=>setState(()=>verified=v==true),title:const Text('Đã xác minh đúng NPP và Neon identity.')),
    ])),actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Hủy')),
      FilledButton(onPressed:!verified?null:(){
        if(email.text.trim().isEmpty||id.text.trim().isEmpty||proof.text.trim().isEmpty)return;
        Navigator.pop(context,{'email':email.text.trim().toLowerCase(),(widget.existing?'ownerId':'subject'):id.text.trim(),
          'verificationRef':proof.text.trim(),if(widget.existing)'active':active});
      },child:const Text('Tiếp tục'))]);
}
