import 'package:flutter/material.dart';
import 'platform/native_channel.dart';
import 'platform/catalog_upload_unsupported.dart'
    if (dart.library.io) 'platform/catalog_upload_io.dart';
import 'auth_api.dart';

class CatalogImages {
  // Per-instance Admin/PWA origin; shared Customer runtime routing follows
  // the Connector/resolver contract. No inherited production fallback.
  static final origin = parseOrigin(const String.fromEnvironment('FBMN_IMAGE_ORIGIN')) ?? '';

  static String? parseOrigin(String value) {
    if (!RegExp(r'^https://[a-z0-9.-]+$').hasMatch(value) ||
        value.contains('tando') || value.contains('tan-do') ||
        value.contains('ik5uf7pptx22qo81b0vzfr2e')) {
      return null;
    }
    final uri = Uri.tryParse(value);
    if (uri == null || uri.host.isEmpty || uri.userInfo.isNotEmpty ||
        uri.hasQuery || uri.hasFragment || uri.path.isNotEmpty) {
      return null;
    }
    final labels = uri.host.split('.');
    final label = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');
    if (labels.length < 2 || !labels.every(label.hasMatch) ||
        !RegExp(r'^[a-z]').hasMatch(labels.last) ||
        const {'local', 'localhost', 'internal'}.contains(labels.last)) {
      return null;
    }
    return uri.origin == value ? value : null;
  }

  static bool canDisplay(Object? key) => origin.isNotEmpty && valid(key);
  static String originFor(BuildContext context) =>
    context.dependOnInheritedWidgetOfExactType<CatalogImageScope>()?.origin ?? origin;
  static bool canDisplayAt(BuildContext context,Object? key)=>originFor(context).isNotEmpty&&valid(key);
  static const _channel = NativeChannel('vn.tando/catalog_image');
  static bool valid(Object? key) => validCatalogMediaKey(key);

  static Future<String?> pickAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pick');

  static Future<String?> pickLogoAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pickLogo');

  static Future<String?> pickPopupAndUpload(AuthApi api, String token) =>
    _pickAndUpload(api, token, 'pickPopup');

  static Future<String?> _pickAndUpload(AuthApi api, String token, String method) async {
    if (!NativeChannel.available) throw const AuthFailure('forbidden', 403);
    if (origin.isEmpty) throw const AuthFailure('not_configured', 503);
    if (!validSessionToken(token)) throw const AuthFailure('unauthorized', 401);
    final bytes = await _channel.invokeMethod<Object>(method);
    if (bytes == null) return null;
    if (bytes is! List<int> || bytes.length < 4 || bytes.length > 2 * 1024 * 1024) {
      throw const AuthFailure('invalid_image');
    }
    // Resolve the current credential AFTER the native picker returns (and after
    // any pending foreground validation), not the token captured by the dialog.
    final reply = api is SessionManager
      ? await api.request(token, (actual) => uploadCatalogImage(origin, actual, bytes, valid))
      : await uploadCatalogImage(origin, token, bytes, valid);
    final key = reply.data['imageKey'];
    if (!valid(key)) throw const AuthFailure('invalid_image');
    return key as String;
  }
}

class CatalogImage extends StatelessWidget {
  const CatalogImage({super.key, required this.imageKey, required this.size});
  final Object? imageKey;
  final double size;
  @override
  Widget build(BuildContext context) {
    Widget placeholder() => Container(width: size, height: size,
      alignment: Alignment.center, color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: Icon(Icons.inventory_2_outlined, size: size / 2));
    if (!CatalogImages.canDisplayAt(context,imageKey)) return placeholder();
    return ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.network(
      '${CatalogImages.originFor(context)}/v1/images/$imageKey',
      width: size, height: size, fit: BoxFit.contain,
      errorBuilder: (_, _, _) => placeholder(),
    ));
  }
}

/// Admin/PWA retain their configured origin. Routed Customer never falls back
/// to a compile-time NPP origin (an empty scoped origin means no images).
class CatalogImageScope extends InheritedWidget {
  const CatalogImageScope({super.key,required this.origin,required super.child});
  final String origin;
  @override
  bool updateShouldNotify(CatalogImageScope oldWidget)=>origin!=oldWidget.origin;
}

class CategoryIcon extends StatelessWidget {
  const CategoryIcon({super.key, this.iconKey, this.line, this.size=46});
  final Object? iconKey,line;
  final double size;
  static IconData iconFor(Object? line)=>switch(line){
    'NOTEBOOK'=>Icons.menu_book_outlined,
    'STATIONERY'=>Icons.edit_outlined,
    _=>Icons.category_outlined,
  };
  @override
  Widget build(BuildContext context){
    final scheme=Theme.of(context).colorScheme;
    Widget fallback()=>Container(width:size,height:size,alignment:Alignment.center,
      decoration:BoxDecoration(color:scheme.primaryContainer,borderRadius:BorderRadius.circular(size*.26)),
      child:Icon(iconFor(line),size:size*.56,color:scheme.onPrimaryContainer));
    if(!CatalogImages.canDisplayAt(context,iconKey))return fallback();
    return Image.network('${CatalogImages.originFor(context)}/v1/images/$iconKey',
      width:size,height:size,fit:BoxFit.contain,excludeFromSemantics:true,
      errorBuilder:(_,_,_)=>fallback());
  }
}

class CategoryLabel extends StatelessWidget {
  const CategoryLabel({super.key,required this.label,this.iconKey,this.line});
  final String label;
  final Object? iconKey,line;
  @override
  Widget build(BuildContext context)=>Row(children:[
    CategoryIcon(iconKey:iconKey,line:line,size:22),
    const SizedBox(width:6),
    Expanded(child:Text(label,maxLines:1,overflow:TextOverflow.ellipsis)),
  ]);
}
