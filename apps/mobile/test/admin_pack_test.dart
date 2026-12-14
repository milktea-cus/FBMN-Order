import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/admin_pack_dialog.dart';
import 'package:tando/core/auth_api.dart';

const product=<String,dynamic>{'id':'base','sku':'BASE','name':'Sản phẩm thử','unit':'Chai','priceVnd':100,'active':true,'variants':[]};

void main(){
  testWidgets('Admin manages independent pack price without changing retail product',(tester)async{
    var price=550;
    Map<String,Object?>? written;
    Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body})async{
      if(method=='GET'){
        expect(path,'products/base/packs');
        return AuthReply({'packs':[{'productId':'pack','baseProductId':'base','baseVariantId':null,'baseSku':'BASE',
          'sku':'PACK','name':'Sản phẩm thử','unit':'Thùng','baseUnit':'Chai','unitsPerCarton':6,
          'priceVnd':price,'active':false,'available':false}]});
      }
      expect(path,'products/base/packs/pack');expect(method,'PUT');
      written=body;price=body!['priceVnd'] as int;
      return const AuthReply({'pack':{'productId':'pack'}});
    }
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminPackDialog(
      product:product,call:call,sessionError:(_)=>fail('unexpected authentication failure')))));
    await tester.pumpAndSettle();
    expect(find.text('BASE'),findsOneWidget);
    expect(find.text('PACK'),findsOneWidget);
    expect(find.text('550đ / Thùng'),findsOneWidget);
    await tester.ensureVisible(find.text('Sửa giá'));
    await tester.tap(find.text('Sửa giá'));await tester.pumpAndSettle();
    final field=find.byWidgetPredicate((w)=>w is TextField&&w.decoration?.labelText=='Giá quy cách (đ)');
    await tester.enterText(field,'650');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Lưu SKU quy cách'));
    await tester.tap(find.text('Lưu SKU quy cách'));await tester.pumpAndSettle();
    expect(written,{'priceVnd':650,'expectedPriceVnd':550,'active':false,'expectedActive':false,'unitsPerCarton':6,'expectedUnitsPerCarton':6});
    expect(find.text('650đ / Thùng'),findsOneWidget);
    expect(find.text('100đ / Chai'),findsOneWidget);
  });

  testWidgets('Closing a stale editor refreshes the current pack price',(tester)async{
    var price=550;
    var reads=0;
    Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body})async{
      if(method=='GET'){
        reads++;
        return AuthReply({'packs':[{'productId':'pack','baseProductId':'base','baseVariantId':null,'baseSku':'BASE',
          'sku':'PACK','unit':'Thùng','baseUnit':'Chai','unitsPerCarton':6,'priceVnd':price,'active':false,'available':false}]});
      }
      expect(method,'PUT');
      expect(body?['expectedPriceVnd'],550);
      price=600;
      throw const AuthFailure('pack_changed',409);
    }
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminPackDialog(
      product:product,call:call,sessionError:(_)=>fail('unexpected authentication failure')))));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Sửa giá'));
    await tester.tap(find.text('Sửa giá'));await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Lưu SKU quy cách'));
    await tester.tap(find.text('Lưu SKU quy cách'));await tester.pumpAndSettle();
    expect(find.textContaining('Tải lại trước khi lưu'),findsOneWidget);
    await tester.tap(find.text('Hủy'));await tester.pumpAndSettle();
    expect(reads,2);
    expect(find.text('600đ / Thùng'),findsOneWidget);
  });

  testWidgets('Admin prices a zero-price draft and explicitly opens it for sale',(tester)async{
    var price=0;
    var active=false;
    final writes=<Map<String,Object?>>[];
    Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body})async{
      if(method=='GET'){
        return AuthReply({'packs':[{'productId':'pack','baseProductId':'base','baseVariantId':null,'baseSku':'BASE',
          'sku':'PACK','unit':'Thùng','baseUnit':'Chai','unitsPerCarton':6,'priceVnd':price,'active':active,'available':active}]});
      }
      expect(path,'products/base/packs/pack');expect(method,'PUT');
      writes.add(Map<String,Object?>.of(body!));
      price=body['priceVnd'] as int;active=body['active'] as bool;
      return const AuthReply({'pack':{'productId':'pack'}});
    }
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminPackDialog(
      product:product,call:call,sessionError:(_)=>fail('unexpected authentication failure')))));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Sửa giá'));
    await tester.tap(find.text('Sửa giá'));await tester.pumpAndSettle();
    final toggle=find.byType(SwitchListTile);
    await tester.ensureVisible(toggle);
    expect(tester.widget<SwitchListTile>(toggle).value,isFalse);
    await tester.tap(find.text('Mở bán'));await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Lưu SKU quy cách'));
    await tester.tap(find.text('Lưu SKU quy cách'));await tester.pumpAndSettle();
    expect(writes,isEmpty);
    expect(find.text('Nhập giá lớn hơn 0 trước khi mở bán.'),findsOneWidget);
    final field=find.byWidgetPredicate((w)=>w is TextField&&w.decoration?.labelText=='Giá quy cách (đ)');
    await tester.ensureVisible(field);
    await tester.enterText(field,'650');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Lưu SKU quy cách'));
    await tester.tap(find.text('Lưu SKU quy cách'));await tester.pumpAndSettle();
    expect(writes.single,{'priceVnd':650,'expectedPriceVnd':0,'active':true,'expectedActive':false,'unitsPerCarton':6,'expectedUnitsPerCarton':6});
    expect(find.text('Đang bán'),findsOneWidget);
    expect(find.text('650đ / Thùng'),findsOneWidget);
  });

  testWidgets('Admin can stage a VPP Hộp with its independent SKU and price',(tester)async{
    Map<String,Object?>? written;
    Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body})async{
      expect(path,'products/base/packs');
      if(method=='GET')return const AuthReply({'packs':[]});
      expect(method,'POST');written=body;
      return const AuthReply({'pack':{'productId':'box'}});
    }
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminPackDialog(
      product:{...product,'productLine':'STATIONERY'},call:call,sessionError:(_)=>fail('unexpected authentication failure')))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Thêm SKU quy cách'));await tester.pumpAndSettle();
    Finder field(String label)=>find.byWidgetPredicate((w)=>w is TextField&&w.decoration?.labelText==label);
    await tester.enterText(field('Mã SKU quy cách'),'BOX');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>));await tester.pumpAndSettle();
    await tester.tap(find.text('Hộp').last);await tester.pumpAndSettle();
    await tester.ensureVisible(field('Số lượng lẻ / quy cách'));
    await tester.enterText(field('Số lượng lẻ / quy cách'),'12');
    await tester.ensureVisible(field('Giá quy cách (đ)'));
    await tester.enterText(field('Giá quy cách (đ)'),'54000');
    FocusManager.instance.primaryFocus?.unfocus();await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Lưu SKU quy cách'));
    await tester.tap(find.text('Lưu SKU quy cách'));await tester.pumpAndSettle();
    expect(written,{'sku':'BOX','baseVariantId':null,'unitsPerCarton':12,'priceVnd':54000,'unit':'Hộp'});
  });

  testWidgets('Before migration admin pack error does not permit writes',(tester)async{
    Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body})async{
      expect(method,'GET');throw const AuthFailure('pack_schema_unavailable',503);
    }
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AdminPackDialog(
      product:product,call:call,sessionError:(_)=>fail('unexpected authentication failure')))));
    await tester.pumpAndSettle();
    expect(find.textContaining('chưa được triển khai dữ liệu'),findsOneWidget);
    final add=find.ancestor(of:find.text('Thêm SKU quy cách'),matching:find.byWidgetPredicate((w)=>w is OutlinedButton));
    expect(tester.widget<OutlinedButton>(add).onPressed,isNull);
  });
}
