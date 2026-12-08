import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'auth_api.dart';
import 'catalog_panel.dart';
import 'ui_feedback.dart';

/// CSV exported from Excel: exactly two columns, UTF-8 with optional BOM,
/// comma, semicolon or tab, plain integer VND and text codes.
List<Map<String,Object?>> parsePriceFile(List<int> bytes) {
  if (bytes.isEmpty || bytes.length > 262144) {
    throw const FormatException('Tệp trống hoặc lớn hơn 256 KB.');
  }
  final String decoded;
  try {
    decoded = utf8.decode(bytes);
  } on FormatException {
    throw const FormatException('Chỉ hỗ trợ file CSV UTF-8. Lưu lại từ Excel rồi chọn file.');
  }
  final text = decoded.startsWith('\uFEFF') ? decoded.substring(1) : decoded;
  final lines = const LineSplitter().convert(text).where((s) => s.trim().isNotEmpty).toList();
  if (lines.isEmpty || lines.length > 201) {
    throw const FormatException('Mỗi tệp tối đa 200 dòng giá.');
  }
  final first = lines.first;
  final separator = first.contains('\t') ? '\t' : first.contains(';') ? ';' : ',';
  String cell(String raw) {
    final value = raw.trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      return value.substring(1, value.length - 1).trim();
    }
    return value;
  }
  final result = <Map<String,Object?>>[];
  final seen = <String>{};
  for (var i = 0; i < lines.length; i++) {
    final parts = lines[i].split(separator).map(cell).toList();
    if (parts.length != 2) {
      throw FormatException('Dòng ${i + 1}: cần đúng 2 cột mã SP và giá.');
    }
    final code = parts[0].toUpperCase();
    final rawPrice = parts[1];
    if (i == 0 && ['MÃ SP','MÃ SẢN PHẨM','MA SP','MA SAN PHAM','SKU','MÃ PHÂN LOẠI','MA PHAN LOAI'].contains(code) &&
        ['GIÁ','GIA','GIÁ (Đ)','GIA (D)','PRICE','PRICEVND'].contains(rawPrice.toUpperCase())) {
      continue;
    }
    final price = int.tryParse(rawPrice);
    if (!RegExp(r'^[A-Z0-9][A-Z0-9._-]{0,63}$').hasMatch(code) ||
        !RegExp(r'^\d{1,13}$').hasMatch(rawPrice) || price == null || price > 1000000000000) {
      throw FormatException('Dòng ${i + 1}: mã hoặc giá không hợp lệ. Giá là số nguyên VND.');
    }
    if (!seen.add(code)) {
      throw FormatException('Dòng ${i + 1}: mã $code bị trùng.');
    }
    result.add({'sku': code, 'priceVnd': price});
  }
  if (result.isEmpty || result.length > 200) {
    throw const FormatException('Cần từ 1 đến 200 dòng giá.');
  }
  return result;
}


const catalogImportColumns=['line','groupCode','groupName','sku','name','unit','priceVnd','retailEnabled','active',
  'theme','themeSku','themePriceVnd','themeActive','packSku','packUnit','unitsPerCarton','packPriceVnd','packActive',
  'imageKey','galleryKeys','themeImageKey','themeGalleryKeys','description'];

// Excel CSV UTF-8; quoted separators and doubled quotes are supported.
// Reject multiline cells rather than silently shifting rows.
List<Map<String,Object?>> parseCatalogFile(List<int> bytes){
  if(bytes.isEmpty||bytes.length>262144)throw const FormatException('Tệp trống hoặc lớn hơn 256 KB.');
  final decoded=utf8.decode(bytes);
  final content=decoded.startsWith('\uFEFF')?decoded.substring(1):decoded;
  final lines=const LineSplitter().convert(content);
  if(lines.length<2||lines.length>41)throw const FormatException('Cần tiêu đề và từ 1 đến 40 dòng danh mục.');
  final first=lines.first;
  final separator=first.contains('\t')?'\t':first.contains(';')?';':',';
  List<String> cells(String line){
    final result=<String>[];
    var value=StringBuffer();
    var quoted=false,closed=false;
    for(var i=0;i<line.length;i++){
      final ch=line[i];
      if(quoted){
        if(ch=='"'){
          if(i+1<line.length&&line[i+1]=='"'){value.write('"');i++;}
          else{quoted=false;closed=true;}
        }else{value.write(ch);}
      }else if(ch==separator){
        result.add(value.toString().trim());value=StringBuffer();closed=false;
      }else if(ch=='"'&&value.isEmpty&&!closed){quoted=true;}
      else if(closed||ch=='"'){throw const FormatException('Ô CSV có dấu ngoặc kép không hợp lệ.');}
      else{value.write(ch);}
    }
    if(quoted)throw const FormatException('Không hỗ trợ nội dung xuống dòng trong ô CSV.');
    result.add(value.toString().trim());return result;
  }
  final header=cells(first);
  if(header.length!=catalogImportColumns.length||
     !List.generate(header.length,(i)=>header[i]==catalogImportColumns[i]).every((v)=>v)){
    throw const FormatException('Sai tiêu đề CSV danh mục. Sao chép tiêu đề mẫu vào Excel.');
  }
  final result=<Map<String,Object?>>[];
  for(var i=1;i<lines.length;i++){
    final row=cells(lines[i]);
    if(row.length!=header.length)throw FormatException('Sai số cột ở dòng '+(i+1).toString()+'.');
    result.add({for(var j=0;j<header.length;j++)header[j]:row[j]});
  }
  return result;
}

class PriceImportDialog extends StatefulWidget {
  const PriceImportDialog({super.key, required this.call, required this.sessionError,this.catalog=false});
  final bool catalog;
  final CatalogCall call;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<PriceImportDialog> createState() => _PriceImportDialogState();
}
class _PriceImportDialogState extends State<PriceImportDialog> {
  List<Map<String,Object?>> input = [];
  List<Map<String,dynamic>> preview = [];
  String? confirmation;
  bool busy = false, valid = false;
  String get endpoint=>widget.catalog?'catalog/import':'prices/import';
  void fail(Object e) {
    if (!mounted) {
      return;
    }
    tandoToast(context, e is FormatException ? e.message : authMessage(e), error: true);
    if (e is AuthFailure && e.invalidSession) {
      widget.sessionError(e);
    }
  }
  Future<void> pick() async {
    if (busy) {
      return;
    }
    setState(() { busy = true; valid = false; input = []; preview = []; confirmation = null; });
    try {
      final bytes = await utilityChannel.invokeMethod<List<int>>('pickPriceFile');
      if (bytes == null || !mounted) {
        return;
      }
      final data = widget.catalog?parseCatalogFile(bytes):parsePriceFile(bytes);
      final reply = await widget.call(endpoint, method: 'POST', body: {'mode': 'preview', 'rows': data});
      final items = rows(reply.data['rows']);
      final fingerprint = reply.data['preview'];
      if (mounted) {
        setState(() {
          input = data; preview = items;
          valid = reply.data['valid'] == true && fingerprint is String;
          confirmation = fingerprint is String ? fingerprint : null;
        });
      }
    } catch (e) {
      fail(e);
    } finally {
      if (mounted) {
        setState(() => busy = false);
      }
    }
  }
  Future<void> apply() async {
    if (busy || !valid || confirmation == null) {
      return;
    }
    setState(() => busy = true);
    try {
      final reply = await widget.call(endpoint, method: 'POST',
        body: {'mode': 'apply', 'rows': input, 'preview': confirmation});
      if (reply.data['updated'] != input.length) {
        throw const AuthFailure('invalid_response');
      }
      if (mounted) {
        Navigator.pop(context, input.length);
      }
    } catch (e) {
      if (mounted) {
        setState(() => valid = false);
        fail(e);
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
      }
    }
  }
  @override
  Widget build(BuildContext context) => PopScope(canPop: !busy, child: AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
    title: Text(widget.catalog?'Nhập danh mục từ Excel':'Nhập file cập nhật giá'),
    content: SizedBox(width: 520, child: SingleChildScrollView(child: Column(
      mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if(widget.catalog)...[
          const Text('CSV UTF-8 lưu từ Excel, tối đa 40 dòng. Chỉ tạo SKU mới; SKU đã có thì dùng nhập file giá.'),
          const Text('line: NOTEBOOK/STATIONERY; cột bật/tắt: 1/0; galleryKeys: phân cách bằng |. Chủ đề và thùng phải có SKU thật. Giá 0 là chưa có giá; Tập Vở chỉ bán thùng.'),
          TextButton.icon(onPressed:busy?null:()async{
            await Clipboard.setData(ClipboardData(text:catalogImportColumns.join(',')));
            if(mounted)tandoToast(context,'Đã sao chép tiêu đề mẫu CSV.');
          },icon:const Icon(Icons.copy),label:const Text('Sao chép tiêu đề mẫu CSV')),
        ]else ...[
          const Text('CSV UTF-8: Mã SP, Giá (VND nguyên), tối đa 200 dòng.'),
          const SizedBox(height: 6),
          const Text('Không thay đổi giá đơn cũ.'),
        ],
        OutlinedButton.icon(onPressed: busy ? null : pick, icon: const Icon(Icons.upload_file), label: const Text('Chọn file CSV')),
        if (busy) const LinearProgressIndicator(),
        if (preview.isNotEmpty) ...[
          Text('Kiểm tra ${preview.length} dòng. ${valid ? 'Sẵn sàng cập nhật.' : 'Có lỗi hoặc dữ liệu đã thay đổi, cần chọn lại file.'}'),
          for (final item in preview) ListTile(contentPadding: EdgeInsets.zero,
            title: Text(asText(item['sku'])),
            subtitle: Text(widget.catalog?'Dòng ${item['row']} · ${asText(item['name'])} · ${asText(item['themeSku'])} ${asText(item['packSku'])} · ${asText(item['status'])}':item['status'] == 'OK'
              ? '${asText(item['name'])} · ${item['kind'] == 'VARIANT' ? 'Phân loại' : 'Sản phẩm'}'
              : item['status'] == 'AMBIGUOUS' ? 'Mã không duy nhất' : 'Không tìm thấy mã'),
            trailing: Text(widget.catalog?(item['status']=='OK'?'Hợp lệ':'Không hợp lệ'):item['status'] == 'OK'
              ? '${money(item['oldPriceVnd'])} → ${money(item['priceVnd'])}' : 'Không hợp lệ')),
        ],
      ],
    ))),
    actions: [
      TextButton(onPressed: busy ? null : () => Navigator.pop(context), child: const Text('Đóng')),
      FilledButton(onPressed: busy || !valid ? null : apply, child: Text(widget.catalog?'Xác nhận tạo danh mục':'Xác nhận cập nhật')),
    ],
  ));
}
