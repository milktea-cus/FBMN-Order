import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/update_gate.dart';

class FakeClient implements UpdateClient {
  UpdateOffer? offer;
  bool offline = false;
  Completer<UpdateOffer?>? pending;
  int checks = 0;
  int downloads = 0;
  int installs = 0;
  String installStatus = 'permission';

  @override
  Future<UpdateOffer?> check() async {
    checks++;
    if (offline) throw PlatformException(code: 'offline');
    final request = pending;
    if (request != null) return request.future;
    return offer;
  }

  @override
  Future<void> download(UpdateOffer offer, ValueChanged<double> progress) async {
    downloads++;
    progress(.5);
    progress(1);
  }

  @override
  Future<String> install(UpdateOffer offer) async {
    installs++;
    return installStatus;
  }
}

UpdateOffer offer({bool required = false, int code = 2}) => UpdateOffer(
  versionCode: code,
  versionName: '1.0.1',
  sha256: List.filled(64, 'a').join(),
  size: 10,
  required: required,
  notes: 'Bản mới',
);

Widget harness(FakeClient client, {bool enabled = true, VoidCallback? business}) =>
    MaterialApp(
      home: UpdateGate(
        client: client,
        enabled: enabled,
        builder: (context, check) => Scaffold(
          appBar: AppBar(actions: [
            if (check != null) IconButton(
              tooltip: 'Check',
              onPressed: check,
              icon: const Icon(Icons.refresh),
            ),
          ]),
          body: Column(children: [
            TextButton(onPressed: business ?? () {}, child: const Text('Business')),
          ]),
        ),
      ),
    );

void main() {
  testWidgets('non Android does not call update client', (tester) async {
    final client = FakeClient()..offer = offer();
    await tester.pumpWidget(harness(client, enabled: false));
    await tester.pumpAndSettle();
    expect(client.checks, 0);
    expect(find.text('Tải cập nhật'), findsNothing);
    expect(find.byTooltip('Check'), findsNothing);
  });

  testWidgets('launch checks and optional update can be deferred', (tester) async {
    final client = FakeClient()..offer = offer();
    await tester.pumpWidget(harness(client));
    await tester.pumpAndSettle();
    expect(client.checks, 1);
    expect(find.text('Có bản cập nhật mới'), findsOneWidget);
    await tester.tap(find.text('Để sau'));
    await tester.pumpAndSettle();
    expect(find.text('Tải cập nhật'), findsNothing);
    await tester.tap(find.byTooltip('Check'));
    await tester.pumpAndSettle();
    expect(client.checks, 2);
    expect(find.text('Tải cập nhật'), findsOneWidget);
  });

  testWidgets('required update blocks business but failed check unlocks', (tester) async {
    final client = FakeClient()..offer = offer(required: true);
    int taps = 0;
    await tester.pumpWidget(harness(client, business: () => taps++));
    await tester.pumpAndSettle();
    expect(find.text('Cần cập nhật để tiếp tục'), findsOneWidget);
    expect(find.text('Để sau'), findsNothing);
    await tester.tap(find.text('Business'), warnIfMissed: false);
    expect(taps, 0);
    client.offline = true;
    await tester.tap(find.text('Kiểm tra lại'));
    await tester.pumpAndSettle();
    expect(find.text('Cần cập nhật để tiếp tục'), findsNothing);
    expect(find.textContaining('Không kiểm tra được'), findsOneWidget);
    await tester.tap(find.text('Business'), warnIfMissed: false);
    expect(taps, 0);
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Business'));
    expect(taps, 1);
  });

  testWidgets('manual check keeps shell geometry and dismisses status', (tester) async {
    final client = FakeClient();
    await tester.binding.setSurfaceSize(const Size(360,640));
    addTearDown(()=>tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(harness(client));
    await tester.pumpAndSettle();
    final business=find.text('Business');
    final before=tester.getRect(business);
    await tester.tap(find.byTooltip('Check'));
    await tester.pumpAndSettle();
    expect(find.text('Chưa có bản cập nhật mới.'),findsOneWidget);
    expect(tester.getRect(business),before);
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();
    expect(find.text('Chưa có bản cập nhật mới.'),findsNothing);
    client.offline=true;
    await tester.tap(find.byTooltip('Check'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Không kiểm tra được'),findsOneWidget);
    expect(tester.getRect(business),before);
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();
    expect(tester.takeException(),isNull);
  });

  for (final required in [false, true]) {
    testWidgets('pending check may be dismissed but validated mandatory offer still blocks: $required', (tester) async {
      final client = FakeClient();
      var taps = 0;
      await tester.pumpWidget(harness(client, business: () => taps++));
      await tester.pumpAndSettle();
      final pending = Completer<UpdateOffer?>();
      client.pending = pending;
      await tester.tap(find.byTooltip('Check'));
      await tester.pump();
      expect(find.text('Đang kiểm tra…'), findsOneWidget);
      await tester.tap(find.text('Đóng'));
      await tester.pumpAndSettle();
      expect(find.text('Đang kiểm tra…'), findsNothing);
      await tester.tap(find.text('Business'));
      expect(taps, 1);
      pending.complete(offer(required: required));
      await tester.pumpAndSettle();
      expect(find.text('Có bản cập nhật mới'), findsNothing);
      expect(find.text('Cần cập nhật để tiếp tục'), required ? findsOneWidget : findsNothing);
      await tester.tap(find.text('Business'), warnIfMissed: false);
      expect(taps, required ? 1 : 2);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  testWidgets('missing native reply times out and late reply cannot reopen the gate', (tester) async {
    final client = FakeClient();
    await tester.pumpWidget(harness(client));
    await tester.pumpAndSettle();
    final pending = Completer<UpdateOffer?>();
    client.pending = pending;
    await tester.tap(find.byTooltip('Check'));
    await tester.pump();
    expect(find.text('Đang kiểm tra…'), findsOneWidget);
    await tester.pump(const Duration(seconds: 41));
    await tester.pumpAndSettle();
    expect(find.textContaining('Không kiểm tra được'), findsOneWidget);
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();
    pending.complete(offer(required: true));
    client.pending = null;
    await tester.pumpAndSettle();
    expect(find.text('Cần cập nhật để tiếp tục'), findsNothing);
    await tester.tap(find.byTooltip('Check'));
    await tester.pumpAndSettle();
    expect(client.checks, 3);
    expect(find.text('Chưa có bản cập nhật mới.'), findsOneWidget);
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();
  });

  testWidgets('a timed-out recheck preserves a validated mandatory offer until fresh policy', (tester) async {
    final client = FakeClient()..offer = offer(required: true);
    var taps = 0;
    await tester.pumpWidget(harness(client, business: () => taps++));
    await tester.pumpAndSettle();
    final pending = Completer<UpdateOffer?>();
    client.pending = pending;
    await tester.tap(find.text('Kiểm tra lại'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 41));
    await tester.pumpAndSettle();
    expect(find.text('Cần cập nhật để tiếp tục'), findsOneWidget);
    expect(find.textContaining('quá thời gian'), findsOneWidget);
    expect(find.text('Để sau'), findsNothing);
    await tester.tap(find.text('Business'), warnIfMissed: false);
    expect(taps, 0);
    pending.complete(null);
    client.pending = null;
    client.offer = null;
    await tester.pumpAndSettle();
    expect(find.text('Cần cập nhật để tiếp tục'), findsOneWidget);
    await tester.tap(find.text('Kiểm tra lại'));
    await tester.pumpAndSettle();
    expect(client.checks, 3);
    expect(find.text('Cần cập nhật để tiếp tục'), findsNothing);
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Business'));
    expect(taps, 1);
  });

  testWidgets('download and installer each need explicit tap', (tester) async {
    final client = FakeClient()..offer = offer();
    await tester.pumpWidget(harness(client));
    await tester.pumpAndSettle();
    expect(client.downloads, 0);
    await tester.tap(find.text('Tải cập nhật'));
    await tester.pumpAndSettle();
    expect(client.downloads, 1);
    expect(client.installs, 0);
    await tester.tap(find.text('Cài đặt'));
    await tester.pumpAndSettle();
    expect(client.installs, 1);
    expect(find.textContaining('Cho phép ứng dụng'), findsOneWidget);
  });

  test('native response is typed and bounded', () {
    expect(UpdateOffer.fromNative({'status': 'none'}), isNull);
    expect(() => UpdateOffer.fromNative({'status': 'available', 'size': -1}),
        throwsFormatException);
  });
}
