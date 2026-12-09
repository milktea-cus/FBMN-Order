import 'dart:typed_data';
import 'package:flutter/services.dart';
import 'control_api.dart';

class NativeTools {
  const NativeTools();
  static const _tools=MethodChannel('vn.fbmn.control/tools');
  static const _update=MethodChannel('vn.fbmn.control/update');
  Future<void> open(String url)async{
    if(safeHttps(url)==null)throw const ControlFailure('invalid_request');
    await _tools.invokeMethod<void>('open',{'url':url});
  }
  Future<Uint8List?> qr(String link)=>_tools.invokeMethod<Uint8List>('qr',{'link':link});
  Future<void> shareQr(String link)=>_tools.invokeMethod<void>('shareQr',{'link':link});
  Future<void> copyPairing(String value)=>_tools.invokeMethod<void>('copyPairing',{'value':value});
  Future<Json> update(String action,[Json args=const {}])async{
    final result=await _update.invokeMapMethod<String,dynamic>(action,args);
    return jsonMap(result);
  }
}
