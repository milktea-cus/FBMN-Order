import 'dart:async';
import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'catalog_panel.dart';
import 'catalog_images.dart';

/// Independent saves for carton SKUs; never submit a retail-product draft.
class AdminPackDialog extends StatefulWidget {
  const AdminPackDialog({super.key, required this.product, required this.call, required this.sessionError});
  final Map<String,dynamic> product;
  final CatalogCall call;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<AdminPackDialog> createState()=>_AdminPackDialogState();
}

class _AdminPackDialogState extends State<AdminPackDialog> {
  List<Map<String,dynamic>> _packs=[];
  bool _busy=false;
  String? _error;
  String get _path=>'products/${itemId(widget.product)}/packs';
  List<Map<String,dynamic>> get _variants=>rows(widget.product['variants']??[]);
  @override
  void initState(){super.initState();unawaited(_load());}

  void _fail(Object e){
    if(!mounted)return;
    setState(()=>_error=authMessage(e));
    if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
  }
  Future<void> _load()async{
    if(_busy)return;
    setState((){_busy=true;_error=null;});
    try{
      final data=rows((await widget.call(_path)).data['packs']);
      for(final p in data){
        itemId({'id':p['productId']});
        if(p['priceVnd'] is! int||p['active'] is! bool||p['unitsPerCarton'] is! int||
          p['sku'] is! String||p['unit'] is! String){
          throw const AuthFailure('invalid_response');
        }
      }
      if(mounted)setState(()=>_packs=data);
    }catch(e){_fail(e);}
    finally{if(mounted)setState(()=>_busy=false);}
  }
  Future<void> _form([Map<String,dynamic>? pack])async{
    if(_busy||_error!=null)return;
    await showDialog<bool>(context:context,barrierDismissible:false,
      builder:(_)=>_PackEditor(product:widget.product,pack:pack,call:widget.call,
        sessionError:widget.sessionError,path:_path));
    // Even a cancelled editor may have encountered a stale price or a lost
    // response. Refresh the authoritative values before the next edit.
    if(mounted)await _load();
  }
  Future<void> _discard(Map<String,dynamic> pack)async{
    if(_busy||_error!=null||pack['active']!=false)return;
    final confirmed=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Bỏ SKU thùng chưa sử dụng?'),
      content:Text('Bỏ mã ${asText(pack['sku'])} để nhập lại liên kết đúng. Không thể bỏ mã đã sử dụng.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Hủy')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Xác nhận bỏ'))]));
    if(!mounted||confirmed!=true)return;
    setState((){_busy=true;_error=null;});
    try{
      await widget.call('$_path/${itemId({'id':pack['productId']})}',method:'DELETE',
        body:{'expectedPriceVnd':pack['priceVnd']});
    }catch(e){_fail(e);}
    finally{if(mounted)setState(()=>_busy=false);}
    if(mounted&&_error==null)await _load();
  }

  Widget _baseRow(Map<String,dynamic> base)=>Padding(
    padding:const EdgeInsets.symmetric(vertical:4),
    child:Row(crossAxisAlignment:CrossAxisAlignment.start,children:[
      CatalogImage(imageKey:base['imageKey']??widget.product['imageKey'],size:40),
      const SizedBox(width:8),
      Expanded(child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Text(asText(base['sku']),style:const TextStyle(fontWeight:FontWeight.w600)),
        if(base['value1']!=null)Text([base['value1'],base['value2']].whereType<String>().where((v)=>v.isNotEmpty).join(' · ')),
        Text(base['active']==false?'Ngừng bán':'Hàng lẻ'),
      ])),
      Flexible(child:Text('${money(base['priceVnd'])} / ${asText(widget.product['unit'])}',
        textAlign:TextAlign.end,style:catalogPriceStyle(context))),
    ]),
  );
  Widget _packRow(Map<String,dynamic> p)=>Card(
    margin:const EdgeInsets.symmetric(vertical:4),
    child:Padding(padding:const EdgeInsets.all(10),child:Column(
      crossAxisAlignment:CrossAxisAlignment.start,children:[
        Row(crossAxisAlignment:CrossAxisAlignment.start,children:[
          CatalogImage(imageKey:p['imageKey'],size:44),
          const SizedBox(width:8),
          Expanded(child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
            Text(asText(p['sku']),style:const TextStyle(fontWeight:FontWeight.bold)),
            Text('SKU lẻ: ${asText(p['baseSku'])}'),
            Text('1 ${asText(p['unit']).toLowerCase()} = ${asText(p['unitsPerCarton'])} ${asText(p['baseUnit'])}'),
            Text('${money(p['priceVnd'])} / ${asText(p['unit'])}',style:catalogPriceStyle(context)),
            Text(p['priceVnd']==0?'Chưa có giá':p['active']!=true?'Chưa mở bán':
              p['available']==true?'Đang bán':'Tạm không khả dụng'),
          ])),
        ]),
        Wrap(spacing:8,children:[
          TextButton.icon(onPressed:_busy||_error!=null?null:()=>_form(p),
            icon:const Icon(Icons.edit_outlined),label:const Text('Sửa giá')),
          if(p['active']==false)TextButton(onPressed:_busy||_error!=null?null:()=>_discard(p),
            child:const Text('Bỏ bản nháp')),
        ]),
      ],
    )),
  );
  @override
  Widget build(BuildContext context)=>PopScope(canPop:!_busy,child:AlertDialog(
    insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
    title:const Text('Quy cách lẻ / thùng'),
    content:SizedBox(width:480,child:SingleChildScrollView(child:Column(
      mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        Text(asText(widget.product['name']),style:Theme.of(context).textTheme.titleMedium),
        const SizedBox(height:8),
        const Text('SKU lẻ',style:TextStyle(fontWeight:FontWeight.bold)),
        for(final base in _variants.isEmpty?[widget.product]:_variants)_baseRow(base),
        const Divider(),
        const Text('SKU thùng / quy cách',style:TextStyle(fontWeight:FontWeight.bold)),
        const Text('Giá độc lập · Dùng ảnh hàng lẻ. SKU mới chưa mở bán.'),
        if(_busy)const LinearProgressIndicator(),
        if(_error!=null) ...[
          Padding(padding:const EdgeInsets.symmetric(vertical:8),
            child:Text(_error!,style:TextStyle(color:Theme.of(context).colorScheme.error))),
          TextButton.icon(onPressed:_busy?null:_load,icon:const Icon(Icons.refresh),label:const Text('Tải lại')),
        ],
        if(!_busy&&_error==null&&_packs.isEmpty)const Padding(
          padding:EdgeInsets.symmetric(vertical:12),child:Text('Chưa có SKU thùng.')),
        for(final p in _packs)_packRow(p),
        OutlinedButton.icon(onPressed:_busy||_error!=null?null:()=>_form(),
          icon:const Icon(Icons.add),label:const Text('Thêm SKU thùng')),
      ],
    ))),
    actions:[TextButton(onPressed:_busy?null:()=>Navigator.pop(context),child:const Text('Đóng'))],
  ));
}

class _PackEditor extends StatefulWidget {
  const _PackEditor({required this.product,required this.pack,required this.call,required this.sessionError,required this.path});
  final Map<String,dynamic> product;
  final Map<String,dynamic>? pack;
  final CatalogCall call;
  final ValueChanged<AuthFailure> sessionError;
  final String path;
  @override
  State<_PackEditor> createState()=>_PackEditorState();
}

class _PackEditorState extends State<_PackEditor>{
  late final _sku=TextEditingController(text:asText(widget.pack?['sku']));
  late final _factor=TextEditingController(text:asText(widget.pack?['unitsPerCarton']));
  late final _price=TextEditingController(text:asText(widget.pack?['priceVnd']??0));
  String _unit='Thùng';
  String? _variant;
  late bool _active=widget.pack?['active']==true;
  bool _busy=false;
  String? _error;
  bool _reloadRequired=false;
  bool get _editing=>widget.pack!=null;
  List<Map<String,dynamic>> get _variants=>rows(widget.product['variants']??[]);
  @override
  void dispose(){_sku.dispose();_factor.dispose();_price.dispose();super.dispose();}
  Future<void> _save()async{
    if(_busy||_reloadRequired)return;
    final price=int.tryParse(_price.text.trim());
    final factor=int.tryParse(_factor.text.trim());
    final sku=_sku.text.trim().toUpperCase();
    if(_active&&price==0){
      setState(()=>_error='Nhập giá lớn hơn 0 trước khi mở bán.');
      return;
    }
    if(price==null||price<0||price>1000000000000||
      factor==null||factor<1||factor>1000000||
      (!_editing&&(!RegExp(r'^[A-Z0-9][A-Z0-9._-]{0,63}{
      setState(()=>_error='Kiểm tra mã SKU, SKU lẻ, số lượng quy đổi và giá (VND).');
      return;
    }
    setState((){_busy=true;_error=null;});
    try{
      final pack=widget.pack;
      if(pack!=null){
        await widget.call('${widget.path}/${itemId({'id':pack['productId']})}',method:'PUT',body:{
          'priceVnd':price,'expectedPriceVnd':pack['priceVnd'],'active':_active,'expectedActive':pack['active'],
          'unitsPerCarton':factor,'expectedUnitsPerCarton':pack['unitsPerCarton'],
        });
      }else{
        await widget.call(widget.path,method:'POST',body:{
          'sku':sku,'baseVariantId':_variant,'unitsPerCarton':factor,'priceVnd':price,'unit':_unit,
        });
      }
      if(mounted)Navigator.pop(context,true);
    }catch(e){
      if(mounted){
        setState((){
          _reloadRequired=!_editing;
          _error=_reloadRequired?'${authMessage(e)}. Đóng để tải lại danh sách trước khi gửi lại.':authMessage(e);
        });
      }
      if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
    }finally{if(mounted)setState(()=>_busy=false);}
  }
  Widget _field(TextEditingController c,String label,int max,{bool numeric=false})=>Padding(
    padding:const EdgeInsets.only(bottom:10),child:TextField(
      controller:c,enabled:!_busy,maxLength:max,keyboardType:numeric?TextInputType.number:TextInputType.text,
      decoration:InputDecoration(labelText:label,counterText:'',border:const OutlineInputBorder())));
  @override
  Widget build(BuildContext context)=>PopScope(canPop:!_busy,child:AlertDialog(
    insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
    title:Text(_editing?'Sửa giá SKU thùng':'Thêm SKU thùng'),
    content:SizedBox(width:440,child:SingleChildScrollView(child:Column(
      mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        if(_editing) ...[
          Text('SKU: ${asText(widget.pack?['sku'])}'),
          Text('SKU lẻ: ${asText(widget.pack?['baseSku'])}'),
          Text('Quy đổi: ${asText(widget.pack?['unitsPerCarton'])} ${asText(widget.pack?['baseUnit'])} / ${asText(widget.pack?['unit'])}'),
          const SizedBox(height:8),
        ]else ...[
          if(_variants.isNotEmpty)
            DropdownButtonFormField<String>(initialValue:_variant,isExpanded:true,
              decoration:const InputDecoration(labelText:'Chọn SKU lẻ'),
              items:[for(final v in _variants)DropdownMenuItem(value:itemId(v),child:Text(
                '${asText(v['sku'])} · ${asText(v['value1'])}${v['active']==false?' (ngừng bán)':''}',
                overflow:TextOverflow.ellipsis))],
              onChanged:_busy?null:(v)=>setState(()=>_variant=v))
          else Text('SKU lẻ: ${asText(widget.product['sku'])}'),
          const SizedBox(height:8),
          _field(_sku,'Mã SKU thùng',64),
          DropdownButtonFormField<String>(initialValue:_unit,isExpanded:true,
            decoration:const InputDecoration(labelText:'Đơn vị bán'),
            items:[for(final u in (widget.product['productLine']=='NOTEBOOK'?const ['Thùng']:const ['Thùng','Cây','Bao']))DropdownMenuItem(value:u,child:Text(u))],
            onChanged:_busy?null:(u){if(u!=null)setState(()=>_unit=u);}),
          const SizedBox(height:10),
        ],
        _field(_factor,'Số lượng lẻ / quy cách',7,numeric:true),
        _field(_price,'Giá quy cách (đ)',13,numeric:true),
        const Text('Giá 0: chưa có giá. Không tự nhân giá lẻ.'),
        if(_editing)SwitchListTile(
          title:const Text('Mở bán'),subtitle:const Text('Bật để khách có thể đặt mua thùng.'),
          value:_active,onChanged:_busy?null:(v)=>setState(()=>_active=v)),
        if(!_editing)const Text('Lưu SKU trước, sau đó sửa giá và bật mở bán.'),
        if(_busy)const LinearProgressIndicator(),
        if(_error!=null)Text(_error!,style:TextStyle(color:Theme.of(context).colorScheme.error)),
      ],
    ))),
    actions:[
      TextButton(onPressed:_busy?null:()=>Navigator.pop(context,false),child:const Text('Hủy')),
      FilledButton(onPressed:_busy||_reloadRequired?null:_save,child:const Text('Lưu SKU thùng')),
    ],
  ));
}
).hasMatch(sku)||(_variants.isNotEmpty&&_variant==null)))){
      setState(()=>_error='Kiểm tra mã SKU, SKU lẻ, số lượng quy đổi và giá (VND).');
      return;
    }
    setState((){_busy=true;_error=null;});
    try{
      final pack=widget.pack;
      if(pack!=null){
        await widget.call('${widget.path}/${itemId({'id':pack['productId']})}',method:'PUT',body:{
          'priceVnd':price,'expectedPriceVnd':pack['priceVnd'],'active':_active,'expectedActive':pack['active'],
        });
      }else{
        await widget.call(widget.path,method:'POST',body:{
          'sku':sku,'baseVariantId':_variant,'unitsPerCarton':factor,'priceVnd':price,'unit':_unit,
        });
      }
      if(mounted)Navigator.pop(context,true);
    }catch(e){
      if(mounted){
        setState((){
          _reloadRequired=!_editing;
          _error=_reloadRequired?'${authMessage(e)}. Đóng để tải lại danh sách trước khi gửi lại.':authMessage(e);
        });
      }
      if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
    }finally{if(mounted)setState(()=>_busy=false);}
  }
  Widget _field(TextEditingController c,String label,int max,{bool numeric=false})=>Padding(
    padding:const EdgeInsets.only(bottom:10),child:TextField(
      controller:c,enabled:!_busy,maxLength:max,keyboardType:numeric?TextInputType.number:TextInputType.text,
      decoration:InputDecoration(labelText:label,counterText:'',border:const OutlineInputBorder())));
  @override
  Widget build(BuildContext context)=>PopScope(canPop:!_busy,child:AlertDialog(
    insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
    title:Text(_editing?'Sửa giá SKU thùng':'Thêm SKU thùng'),
    content:SizedBox(width:440,child:SingleChildScrollView(child:Column(
      mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        if(_editing) ...[
          Text('SKU: ${asText(widget.pack?['sku'])}'),
          Text('SKU lẻ: ${asText(widget.pack?['baseSku'])}'),
          Text('Quy đổi: ${asText(widget.pack?['unitsPerCarton'])} ${asText(widget.pack?['baseUnit'])} / ${asText(widget.pack?['unit'])}'),
          const SizedBox(height:8),
        ]else ...[
          if(_variants.isNotEmpty)
            DropdownButtonFormField<String>(initialValue:_variant,isExpanded:true,
              decoration:const InputDecoration(labelText:'Chọn SKU lẻ'),
              items:[for(final v in _variants)DropdownMenuItem(value:itemId(v),child:Text(
                '${asText(v['sku'])} · ${asText(v['value1'])}${v['active']==false?' (ngừng bán)':''}',
                overflow:TextOverflow.ellipsis))],
              onChanged:_busy?null:(v)=>setState(()=>_variant=v))
          else Text('SKU lẻ: ${asText(widget.product['sku'])}'),
          const SizedBox(height:8),
          _field(_sku,'Mã SKU thùng',64),
          DropdownButtonFormField<String>(initialValue:_unit,isExpanded:true,
            decoration:const InputDecoration(labelText:'Đơn vị bán'),
            items:[for(final u in const ['Thùng','Cây','Bao'])DropdownMenuItem(value:u,child:Text(u))],
            onChanged:_busy?null:(u){if(u!=null)setState(()=>_unit=u);}),
          const SizedBox(height:10),
          _field(_factor,'Số lượng lẻ / quy cách',7,numeric:true),
        ],
        _field(_price,'Giá quy cách (đ)',13,numeric:true),
        const Text('Giá 0: chưa có giá. Không tự nhân giá lẻ.'),
        if(_editing)SwitchListTile(
          title:const Text('Mở bán'),subtitle:const Text('Bật để khách có thể đặt mua thùng.'),
          value:_active,onChanged:_busy?null:(v)=>setState(()=>_active=v)),
        if(!_editing)const Text('Lưu SKU trước, sau đó sửa giá và bật mở bán.'),
        if(_busy)const LinearProgressIndicator(),
        if(_error!=null)Text(_error!,style:TextStyle(color:Theme.of(context).colorScheme.error)),
      ],
    ))),
    actions:[
      TextButton(onPressed:_busy?null:()=>Navigator.pop(context,false),child:const Text('Hủy')),
      FilledButton(onPressed:_busy||_reloadRequired?null:_save,child:const Text('Lưu SKU thùng')),
    ],
  ));
}
