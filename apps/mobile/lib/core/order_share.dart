import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'catalog_panel.dart' show asText, row, rows, money;
import 'customer_actions.dart';
import 'order_presentation.dart';
import 'ordering_panel.dart' show orderStatus, orderTime;
import 'ui_feedback.dart';
import 'platform/native_channel.dart';
import 'platform/web_capabilities.dart';

typedef _Field = ({String label, String value});
typedef _Line = ({String text, String style});

class _ReceiptItem {
  _ReceiptItem(Map<String,dynamic> item):
    name=asText(item['name']),sku=asText(item['sku']),
    quantity=asText(item['quantity']),unit=asText(item['unit']),
    price=money(item['unitPriceVnd']),total=money(item['lineTotalVnd']),
    conversion=lineConversion(item);
  final String name,sku,quantity,unit,price,total,conversion;
  String get title=>'$name [$sku]';
  String get detail=>'$quantity $unit × $price';
}

// One set of already-authorized business snapshot fields for preview, copy and
// native export. Never recompute totals or take private data from other fields.
class _Receipt {
  _Receipt(Map<String,dynamic> order,{required bool includeGps,required bool includeCustomerIdentity}):
    code=asText(order['code']),date=orderTime(order['createdAt']),status=orderStatus(order['status']),
    total=money(order['totalVnd']),notes=asText(order['notes']),
    maps=orderMapUri(order,includeGps:includeGps),gps=includeGps&&hasGps(order),
    items=rows(order['items']).map(_ReceiptItem.new).toList(){
    final store=includeCustomerIdentity?orderStoreName(order):'';
    final owner=includeCustomerIdentity?orderOwnerName(order):'';
    delivery=[
      if(store.isNotEmpty)(label:'Cửa hàng',value:store),
      if(owner.isNotEmpty)(label:store.isNotEmpty?'Chủ cửa hàng':'Khách hàng',value:owner),
      (label:'Người nhận',value:asText(order['recipient'])),
      (label:'Điện thoại',value:asText(order['phone'])),
      (label:'Địa chỉ',value:asText(order['address'])),
    ];
    if(order['invoice'] is Map){
      final bill=row(order['invoice']);
      invoice=[
        '${asText(bill['legalName'])} · MST: ${asText(bill['taxCode'])}',
        asText(bill['billingAddress']),
        'Email hóa đơn: ${asText(bill['invoiceEmail'])}',
      ];
    }
  }
  final String code,date,status,total,notes;
  final Uri? maps;
  final bool gps;
  final List<_ReceiptItem> items;
  late final List<_Field> delivery;
  List<String>? invoice;
  static const disclaimer='Phiếu nội dung đơn hàng, không phải hóa đơn thuế.';
  String get mapsLabel=>gps?'Google Maps':'Google Maps (tìm theo địa chỉ)';

  List<_Line> get lines=>[
    (text:'FBMN — ĐƠN HÀNG',style:'title'),
    (text:'Mã đơn: $code',style:'normal'),
    (text:'Ngày đặt: $date',style:'normal'),
    (text:'Trạng thái: $status',style:'normal'),
    for(final field in delivery)
      (text:'${field.label}: ${field.value}',style:field.label=='Cửa hàng'?'emphasis':'normal'),
    if(maps!=null)...[
      (text:'$mapsLabel:',style:'emphasis'),
      (text:maps.toString(),style:'map'),
    ],
    (text:'────────────────────────',style:'divider'),
    (text:'MẶT HÀNG',style:'section'),
    for(var i=0;i<items.length;i++)...[
      (text:'${i+1}. ${items[i].title}',style:'emphasis'),
      (text:'    ${items[i].detail} = ${items[i].total}',style:'normal'),
      if(items[i].conversion.isNotEmpty)(text:'    ${items[i].conversion}',style:'normal'),
    ],
    (text:'────────────────────────',style:'divider'),
    (text:'TỔNG CỘNG: $total',style:'total'),
    if(invoice!=null)...[
      (text:'Thông tin xuất hóa đơn:',style:'section'),
      for(final line in invoice!)(text:line,style:'normal'),
    ],
    if(notes.isNotEmpty)(text:'Ghi chú: $notes',style:'normal'),
    (text:disclaimer,style:'secondary'),
  ];
  String get text=>"${lines.map((line)=>line.text).join('\n')}\n";

  // Style offsets refer to the exact same UTF-16 text as the clipboard.
  // The native renderer uses these ranges, not heuristics on customer strings.
  Map<String,Object> fileArguments(String format){
    final buffer=StringBuffer();
    final styles=<Map<String,Object>>[];
    for(final line in lines){
      final start=buffer.length;
      buffer.writeln(line.text);
      if(line.style!='normal'&&line.text.isNotEmpty){
        styles.add({'start':start,'end':start+line.text.length,'role':line.style});
      }
    }
    return {'text':buffer.toString(),'format':format,'styles':styles};
  }
}

/// Export only business-facing snapshot fields. No audit, activation email,
/// internal IDs, access tokens, or customer history.
String orderShareText(Map<String,dynamic> order,{bool includeGps=true,bool includeCustomerIdentity=false})=>
  _Receipt(order,includeGps:includeGps,includeCustomerIdentity:includeCustomerIdentity).text;

Future<void> showOrderShare(BuildContext context,Map<String,dynamic> order,{required bool admin}) async {
  final customer=order['customer'];
  final zalo=admin&&customer is Map?contactNumber(customer['zalo']):null;
  await showDialog<void>(context:context,builder:(_)=>_ShareDialog(order:order,zalo:zalo,admin:admin));
}
class _ShareDialog extends StatefulWidget{
  const _ShareDialog({required this.order,required this.zalo,required this.admin});
  final bool admin;
  final Map<String,dynamic> order;
  final String? zalo;
  @override
  State<_ShareDialog> createState()=>_ShareDialogState();
}
class _ShareDialogState extends State<_ShareDialog>{
  bool busy=false;
  bool includeGps=true;
  _Receipt get receipt=>_Receipt(widget.order,includeGps:includeGps,includeCustomerIdentity:widget.admin);
  Future<void> copy()async{
    try{
      await Clipboard.setData(ClipboardData(text:receipt.text));
      if(mounted)tandoToast(context,'Đã sao chép nội dung.');
    }catch(_){if(mounted)tandoToast(context,'Không sao chép được nội dung.',error:true);}
  }
  Future<void> shareBrowser(bool image)async{
    if(busy||!browserSharingAvailable)return;
    final text=receipt.text;
    setState(()=>busy=true);
    try{
      final result=await browserShare(text,image);
      if(!mounted)return;
      if(result=='download'){
        tandoToast(context,'Đã yêu cầu tải ảnh PNG.');
      }else if(result!='shared'&&result!='cancelled'){
        tandoToast(context,image?'Không xuất được ảnh. Hãy sao chép text.':
          'Trình duyệt không chia sẻ được. Hãy chọn Sao chép.',error:true);
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> file(String format)async{
    if(!NativeChannel.available){
      if(format=='png')await shareBrowser(true);
      return;
    }
    if(busy||(format!='png'&&(!widget.admin||format!='pdf')))return;
    final arguments=receipt.fileArguments(format);
    setState(()=>busy=true);
    try{await utilityChannel.invokeMethod<void>('shareOrder',arguments);}
    catch(_){
      if(mounted){
        tandoToast(context,format=='png'?
          (widget.admin?'Không xuất được ảnh. Có thể chọn PDF hoặc sao chép text.':'Không xuất được ảnh. Hãy sao chép text.'):'Không xuất được PDF.',error:true);
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }

  Widget _button(IconData icon,String label,VoidCallback action)=>OutlinedButton(
    onPressed:busy?null:action,
    style:OutlinedButton.styleFrom(minimumSize:const Size(0,48),padding:const EdgeInsets.symmetric(horizontal:8,vertical:10)),
    child:Row(mainAxisAlignment:MainAxisAlignment.center,children:[
      Icon(icon,size:20),const SizedBox(width:6),
      Flexible(child:Text(label,textAlign:TextAlign.center)),
    ]),
  );
  Widget _footer(){
    final buttons=[
      _button(Icons.copy,'Sao chép',copy),
      if(browserSharingAvailable)_button(Icons.share_outlined,'Chia sẻ text',()=>shareBrowser(false)),
      if(NativeChannel.available||browserSharingAvailable)_button(Icons.image_outlined,'Ảnh PNG',()=>file('png')),
      if(NativeChannel.available&&widget.admin)_button(Icons.picture_as_pdf_outlined,'File PDF',()=>file('pdf')),
      if(NativeChannel.available&&widget.zalo!=null)_button(Icons.chat_outlined,'Mở Zalo khách',()=>openContact(context,widget.zalo!,'zalo')),
    ];
    return Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      const Divider(height:16),
      if(busy)const LinearProgressIndicator(),
      for(var i=0;i<buttons.length;i+=2)...[
        if(i>0)const SizedBox(height:8),
        IntrinsicHeight(child:Row(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          Expanded(child:buttons[i]),
          if(i+1<buttons.length)...[const SizedBox(width:8),Expanded(child:buttons[i+1])],
        ])),
      ],
      Align(alignment:Alignment.centerRight,child:TextButton(
        onPressed:busy?null:()=>Navigator.pop(context),child:const Text('Đóng'))),
    ]);
  }

  @override
  Widget build(BuildContext context){
    final current=receipt;
    final header=Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      Text('Chia sẻ đơn hàng',style:Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight:FontWeight.w700)),
      if(hasGps(widget.order))CheckboxListTile(
        contentPadding:EdgeInsets.zero,
        title:const Text('Kèm vị trí GPS chính xác'),
        subtitle:const Text('Tọa độ có thể được chuyển tiếp. Bỏ chọn để chỉ gửi địa chỉ.'),
        value:includeGps,
        onChanged:busy?null:(value)=>setState(()=>includeGps=value??false),
      ),
    ]);
    final preview=_ReceiptPreview(receipt:current);
    final footer=_footer();
    return PopScope(canPop:!busy,child:Dialog(
      insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
      child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:560),child:Padding(
        padding:const EdgeInsets.fromLTRB(16,16,16,8),
        child:LayoutBuilder(builder:(context,constraints){
          // Keep the GPS choice and export buttons visible at normal sizes.
          // Short screens/large accessibility text can scroll the entire sheet.
          final compact=constraints.maxHeight<560||MediaQuery.textScalerOf(context).scale(14)>19;
          return SizedBox(width:560,child:compact?
            SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
              header,const SizedBox(height:12),preview,footer,
            ])):
            Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
              header,const SizedBox(height:12),
              Flexible(child:SingleChildScrollView(child:preview)),
              footer,
            ]));
        }),
      )),
    ));
  }
}

class _ReceiptPreview extends StatelessWidget{
  const _ReceiptPreview({required this.receipt});
  final _Receipt receipt;
  @override
  Widget build(BuildContext context){
    final theme=Theme.of(context), colors=theme.colorScheme;
    final secondary=theme.textTheme.bodySmall?.copyWith(color:colors.onSurfaceVariant);
    final section=theme.textTheme.titleSmall?.copyWith(fontWeight:FontWeight.w700,color:colors.primary);
    final totalStyle=theme.textTheme.titleLarge?.copyWith(fontWeight:FontWeight.w800,color:colors.primary);
    return Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      Text('FBMN — ĐƠN HÀNG',style:section),
      const SizedBox(height:4),
      Text('Mã đơn: ${receipt.code}',style:secondary),
      Text('Ngày đặt: ${receipt.date}',style:secondary),
      Align(alignment:Alignment.centerLeft,child:Container(
        margin:const EdgeInsets.only(top:6),padding:const EdgeInsets.symmetric(horizontal:8,vertical:4),
        decoration:BoxDecoration(color:colors.secondaryContainer,borderRadius:BorderRadius.circular(8)),
        child:Text(receipt.status,style:theme.textTheme.bodySmall?.copyWith(color:colors.onSecondaryContainer,fontWeight:FontWeight.w600)),
      )),
      const Divider(height:24),
      Text('THÔNG TIN GIAO HÀNG',style:section),
      const SizedBox(height:8),
      for(final field in receipt.delivery)Padding(padding:const EdgeInsets.only(bottom:4),
        child:Text('${field.label}: ${field.value}',style:field.label=='Cửa hàng'?
          theme.textTheme.bodyMedium?.copyWith(fontWeight:FontWeight.w700):null)),
      if(receipt.maps!=null)Padding(padding:const EdgeInsets.only(top:4),child:Row(children:[
        Icon(Icons.place_outlined,size:20,color:colors.primary),const SizedBox(width:6),
        Expanded(child:Text(receipt.gps?'Google Maps • Vị trí GPS':'Google Maps • Theo địa chỉ',
          key:const ValueKey('share-map-preview'),style:theme.textTheme.bodySmall?.copyWith(color:colors.primary))),
      ])),
      const Divider(height:24),
      Text('MẶT HÀNG',style:section),
      for(var i=0;i<receipt.items.length;i++)...[
        const SizedBox(height:10),
        Text('${i+1}. ${receipt.items[i].title}',style:theme.textTheme.bodyMedium?.copyWith(fontWeight:FontWeight.w600)),
        const SizedBox(height:4),
        Wrap(alignment:WrapAlignment.spaceBetween,crossAxisAlignment:WrapCrossAlignment.center,spacing:8,runSpacing:4,children:[
          Text(receipt.items[i].detail,style:secondary),
          Text(receipt.items[i].total,style:theme.textTheme.bodyMedium?.copyWith(fontWeight:FontWeight.w700)),
        ]),
        if(receipt.items[i].conversion.isNotEmpty)Text(receipt.items[i].conversion,style:secondary),
        if(i+1<receipt.items.length)const Divider(height:16),
      ],
      const SizedBox(height:12),
      Container(padding:const EdgeInsets.all(12),decoration:BoxDecoration(
        color:colors.primaryContainer,borderRadius:BorderRadius.circular(10)),
        child:Wrap(alignment:WrapAlignment.spaceBetween,crossAxisAlignment:WrapCrossAlignment.center,spacing:8,runSpacing:4,children:[
          Text('TỔNG CỘNG',style:theme.textTheme.titleSmall?.copyWith(color:colors.onPrimaryContainer,fontWeight:FontWeight.w800)),
          Text(receipt.total,key:const ValueKey('share-order-total'),style:totalStyle?.copyWith(color:colors.onPrimaryContainer)),
        ])),
      if(receipt.invoice!=null)ExpansionTile(
        tilePadding:EdgeInsets.zero,childrenPadding:const EdgeInsets.only(bottom:8),
        expandedCrossAxisAlignment:CrossAxisAlignment.stretch,
        title:const Text('Thông tin xuất hóa đơn'),
        subtitle:const Text('Luôn kèm khi xuất đơn'),
        children:[for(final line in receipt.invoice!)Padding(padding:const EdgeInsets.only(bottom:4),child:Text(line))],
      ),
      if(receipt.notes.isNotEmpty)Padding(padding:const EdgeInsets.only(top:8),child:Text('Ghi chú: ${receipt.notes}')),
      const SizedBox(height:8),
      Text(_Receipt.disclaimer,style:secondary),
    ]);
  }
}
