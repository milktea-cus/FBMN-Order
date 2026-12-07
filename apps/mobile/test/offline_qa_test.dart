import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/app.dart';
import 'package:tando/core/auth_api.dart';
import '../qa/demo.dart';

void main() {
  test('offline fixture enforces role, credentials and local session', () async {
    final api = OfflineApi(AppChannel.customer);
    await expectLater(api.call('/api/v1/me'), throwsA(isA<AuthFailure>()));
    final reply = await api.call('/api/v1/auth/login', method: 'POST',
      body: {'email': demoEmail, 'password': demoPassword});
    expect(AuthAccount.fromReply(reply).role, 'CUSTOMER');
    await expectLater(api.call('/api/v1/admin/session', token: reply.token),
      throwsA(isA<AuthFailure>()));
    expect((await api.call('/api/v1/me/addresses', token: reply.token)).data['addresses'], hasLength(1));
    await api.call('/api/v1/me/addresses', method: 'POST', token: reply.token,
      body: {'label': 'Mẫu', 'recipient': 'Mẫu', 'phone': '000', 'address': 'Mẫu'});
    expect((await api.call('/api/v1/me/addresses', token: reply.token)).data['addresses'], hasLength(2));
    await api.call('/api/v1/auth/logout', method: 'POST', token: reply.token);
    await expectLater(api.call('/api/v1/me', token: reply.token), throwsA(isA<AuthFailure>()));
  });

  for (final channel in AppChannel.values) {
    testWidgets('offline QA uses real login and navigation: $channel', (tester) async {
      await tester.pumpWidget(offlineApp(channel));
      await tester.pumpAndSettle();
      expect(find.textContaining('KIỂM THỬ OFFLINE'), findsOneWidget);
      expect(find.byType(NavigationBar), findsNothing);
      await tester.enterText(find.byType(TextFormField).at(0), demoEmail);
      await tester.enterText(find.byType(TextFormField).at(1), demoPassword);
      final button = find.widgetWithText(FilledButton, 'Đăng nhập');
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(find.byType(NavigationBar), findsOneWidget);
      expect(find.textContaining('KIỂM THỬ OFFLINE'), findsOneWidget);
      expect(find.text(channel == AppChannel.admin ? 'Khách hàng' : 'Sản phẩm'), findsOneWidget);
    });
  }
}
