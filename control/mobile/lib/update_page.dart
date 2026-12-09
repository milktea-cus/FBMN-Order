import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'control_api.dart';
import 'native_tools.dart';
import 'ui.dart';

class UpdatePage extends StatefulWidget {
  const UpdatePage({super.key});
  @override State<UpdatePage> createState()=>_UpdatePageState();
}
class _UpdatePageState extends State<UpdatePage>{
  final tools=const NativeTools();
  static const channel=MethodChannel('vn.fbmn.control/update');
  Json? offer;
  bool busy=false,ready=false,checked=false;
  String? error;
  double? progress;
  @override void initState(){super.initState();channel.setMethodCallHandler((call)async{
    if(!mounted||call.method!='progress'||offer==null)return;
    final a=call.arguments;
    if(a is Map&&a['versionCode']==offer!['versionCode']&&a['sha256']==offer!['sha256']&&a['received'] is num&&a['total'] is num&&a['total']>0){
      setState(()=>progress=(a['received']/a['total']).clamp(0.0,1.0).toDouble());
    }
  });unawaited(run('check'));}
  @override void dispose(){channel.setMethodCallHandler(null);super.dispose();}
  Future<void> run(String action)async{
    if(busy)return;
    setState((){busy=true;error=null;progress=null;});
    var recheck=false;
    try{
      final result=await tools.update(action,action=='check'?{}:{'versionCode':offer!['versionCode'],'sha256':offer!['sha256']});
      if(!mounted)return;
      setState((){
        if(action=='check'){checked=true;offer=result['status']=='available'?result:null;ready=offer?['ready']==true;}
        if(action=='download')ready=result['status']=='ready';
      });
      if(action=='install'&&mounted&&result['status']=='permission')message(context,'Cho phép cài APK, quay lại và bấm Cài đặt lần nữa.');
    }on PlatformException catch(e){
      if(mounted){setState((){
        if(e.code=='release_changed'){offer=null;ready=false;checked=false;recheck=true;}
        else if(action!='check'){ready=false;error='Không xác minh được APK. Tải lại bản cập nhật.';}
        else{offer=null;ready=false;error='Chưa kiểm tra được nguồn phát hành Control.';}
      });}
    }catch(_){if(mounted)setState((){ready=false;error='Chưa có nguồn phát hành Control đã cấu hình hoặc không kiểm tra được APK.';});}
    finally{if(mounted)setState(()=>busy=false);}
    if(recheck&&mounted)await run('check');
  }
  @override Widget build(BuildContext context)=>Scaffold(appBar:AppBar(title:const Text('Cập nhật Control')),body:ListView(padding:const EdgeInsets.all(20),children:[
    const Text('APK Control độc lập. Chỉ cài bản mới hơn, đúng package, SHA-256 và chứng thư ký của ứng dụng hiện tại.'),
    const SizedBox(height:16),
    if(busy)LinearProgressIndicator(value:progress),
    if(error!=null)Text(error!),
    if(checked&&offer==null&&error==null)const Text('Không có bản cập nhật mới.'),
    if(offer!=null)...[
      Text('Phiên bản ${display(offer!['versionName'])}',style:Theme.of(context).textTheme.titleLarge),
      Text(display(offer!['notes'])),if(offer!['required']==true)const Text('Bản cập nhật được yêu cầu.'),
      FilledButton(onPressed:busy?null:()=>run('download'),child:Text(ready?'Kiểm tra/tải lại APK':'Tải APK')),
      FilledButton.tonal(onPressed:busy||!ready?null:()=>run('install'),child:const Text('Cài đặt')),
    ],
    OutlinedButton(onPressed:busy?null:()=>run('check'),child:const Text('Kiểm tra lại')),
  ]));
}
