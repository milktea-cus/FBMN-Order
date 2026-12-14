import 'auth_contract.dart';

const catalogPackUnits=['Thùng','Cây','Bao','Hộp'];

// Only independently orderable packs enter customer/sales projections.
// Never infer a carton from an SKU suffix, retail price or conversion factor.
List<Map<String,dynamic>> catalogPackRows(Map<String,dynamic> product){
  final raw=product['packs'];
  if(raw==null)return [];
  if(raw is! List||raw.length>200)throw const AuthFailure('invalid_response');
  final ids=<String>{}, result=<Map<String,dynamic>>[];
  final variantRows=product['variants']??product['searchVariants'];
  bool id(Object? x)=>x is String&&RegExp(r'^[A-Za-z0-9_-]{1,100}$').hasMatch(x);
  for(final x in raw){
    if(x is! Map<String,dynamic>)throw const AuthFailure('invalid_response');
    final packId=x['productId'],baseId=x['baseVariantId'],sku=x['sku'],price=x['priceVnd'],factor=x['unitsPerCarton'];
    if(!id(packId)||packId==product['id']||!ids.add(packId as String)||
       (product['hasVariants']==true)!=(baseId!=null)||(baseId!=null&&!id(baseId))||
       (baseId!=null&&variantRows is List&&!variantRows.any((v)=>v is Map&&v['id']==baseId&&v['active']!=false))||
       sku is! String||!RegExp(r'^[A-Z0-9][A-Z0-9._-]{0,63}$').hasMatch(sku)||
       !catalogPackUnits.contains(x['unit'])||(product['productLine']=='NOTEBOOK'&&x['unit']!='Thùng')||(price!=null&&(price is! int||price<=0||price>1000000000000))||
       factor is! int||factor<1||factor>1000000){
      throw const AuthFailure('invalid_response');
    }
    result.add({for(final key in ['productId','baseVariantId','sku','unit','unitsPerCarton','priceVnd']) key:x[key]});
  }
  return result;
}

/// Missing flags are tolerated for old cached/API fixtures; known notebook
/// families can never be selected as retail, even on an offline draft.
bool catalogRetailOrderable(Map<String,dynamic> p,[Map<String,dynamic>? variant]) =>
    p['productLine']!='NOTEBOOK' && p['retailEnabled']!=false && p['retailOrderable']!=false &&
    variant?['retailOrderable']!=false;
String catalogSaleUnit(Map<String,dynamic> p) =>
    p['productLine']=='NOTEBOOK'?'Thùng':catalogRetailOrderable(p)?(p['unit']?.toString()??''):'Quy cách';
