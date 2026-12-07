import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'platform/native_channel.dart';

@immutable
class UpdateOffer {
  const UpdateOffer({
    required this.versionCode,
    required this.versionName,
    required this.sha256,
    required this.size,
    required this.required,
    required this.notes,
    this.ready = false,
  });

  final int versionCode;
  final String versionName;
  final String sha256;
  final int size;
  final bool required;
  final String notes;
  final bool ready;

  String get key => '$versionCode-$sha256';

  Map<String, Object> get request => {
    'versionCode': versionCode,
    'sha256': sha256,
  };

  static UpdateOffer? fromNative(Map<Object?, Object?> result) {
    if (result['status'] == 'none') return null;
    if (result['status'] != 'available') {
      throw const FormatException('Invalid update response');
    }
    final code = result['versionCode'];
    final name = result['versionName'];
    final hash = result['sha256'];
    final size = result['size'];
    final required = result['required'];
    final notes = result['notes'];
    final ready = result['ready'];
    if (code is! int || code <= 0 || code > 2100000000 ||
        name is! String || name.isEmpty || name.length > 64 ||
        hash is! String || !RegExp(r'^[a-f0-9]{64}$').hasMatch(hash) ||
        size is! int || size <= 0 || size > 100 * 1024 * 1024 ||
        required is! bool || notes is! String || notes.length > 2000 ||
        ready is! bool) {
      throw const FormatException('Invalid update metadata');
    }
    return UpdateOffer(
      versionCode: code,
      versionName: name,
      sha256: hash,
      size: size,
      required: required,
      notes: notes,
      ready: ready,
    );
  }
}

abstract interface class UpdateClient {
  Future<UpdateOffer?> check();
  Future<void> download(UpdateOffer offer, ValueChanged<double> progress);
  Future<String> install(UpdateOffer offer);
}

class AndroidUpdateClient implements UpdateClient {
  static const _channel = NativeChannel('vn.tando/app_update');

  @override
  Future<UpdateOffer?> check() async {
    final response = await _channel.invokeMapMethod<Object?, Object?>('check');
    if (response == null) throw const FormatException('Missing response');
    return UpdateOffer.fromNative(response);
  }

  @override
  Future<void> download(UpdateOffer offer, ValueChanged<double> progress) async {
    _channel.setMethodCallHandler((call) async {
      final args = call.arguments;
      if (call.method == 'progress' && args is Map &&
          args['versionCode'] == offer.versionCode &&
          args['sha256'] == offer.sha256) {
        final received = args['received'];
        final total = args['total'];
        if (received is int && total is int && total == offer.size &&
            received >= 0 && received <= total) {
          progress(received / total);
        }
      }
    });
    try {
      final response = await _channel.invokeMapMethod<Object?, Object?>(
        'download', offer.request,
      );
      if (response?['status'] != 'ready') {
        throw const FormatException('APK not ready');
      }
    } finally {
      _channel.setMethodCallHandler(null);
    }
  }

  @override
  Future<String> install(UpdateOffer offer) async {
    final response = await _channel.invokeMapMethod<Object?, Object?>(
      'install', offer.request,
    );
    final status = response?['status'];
    if (status != 'permission' && status != 'installer') {
      throw const FormatException('Installer unavailable');
    }
    return status as String;
  }
}

typedef UpdateShellBuilder = Widget Function(
  BuildContext context, VoidCallback? check,
);

/// Android only. Web/iOS never calls Android channels or shows APK controls.
/// A failed network check never turns a previously usable app into a locked app.
class UpdateGate extends StatefulWidget {
  const UpdateGate({
    super.key,
    required this.builder,
    this.client,
    this.enabled,
  });

  final UpdateShellBuilder builder;
  final UpdateClient? client;
  final bool? enabled;

  @override
  State<UpdateGate> createState() => _UpdateGateState();
}

class _UpdateGateState extends State<UpdateGate> with WidgetsBindingObserver {
  static const _playBuild = bool.fromEnvironment('TANDO_PLAY_BUILD');
  bool get _play => _playBuild && !kIsWeb && defaultTargetPlatform == TargetPlatform.android;
  late final bool _enabled;
  late final UpdateClient _client;
  UpdateOffer? _offer;
  String? _dismissed;
  String? _message;
  bool _checking = false;
  bool _manualChecking = false;
  bool _downloading = false;
  bool _installing = false;
  bool _ready = false;
  double? _progress;

  bool get _busy => _checking || _downloading || _installing;
  bool get _required => _offer?.required ?? false;

  @override
  void initState() {
    super.initState();
    _enabled = !_play && !kIsWeb && (widget.enabled ?? defaultTargetPlatform == TargetPlatform.android);
    _client = widget.client ?? AndroidUpdateClient();
    if (_enabled) {
      WidgetsBinding.instance.addObserver(this);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _check();
      });
    }
  }

  @override
  void dispose() {
    if (_enabled) WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (_enabled && state == AppLifecycleState.resumed) _check();
  }

  Future<void> _check({bool manual = false}) async {
    if (!_enabled || _busy || !mounted) return;
    setState(() {
      _checking = true;
      _manualChecking = manual;
      if (manual) {
        _dismissed = null;
        _message = null;
      }
    });
    try {
      // Bound the entire platform reply, including time in the native queue.
      // The timeout does not cancel native work; any late reply is ignored.
      final offer = await _client.check().timeout(const Duration(seconds: 40));
      if (!mounted) return;
      setState(() {
        _offer = offer;
        _ready = offer?.ready ?? false;
        _progress = null;
        if (manual && !_manualChecking && offer != null && !offer.required) {
          _dismissed = offer.key;
        }
        _message = offer == null && _manualChecking ? 'Chưa có bản cập nhật mới.' : null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        // A Dart deadline only means the platform operation is still
        // unanswered. Do not revoke an already validated mandatory policy
        // on that deadline. Keep retry/install available once _checking ends.
        if (error is TimeoutException && _required) {
          _message = 'Kiểm tra bản cập nhật quá thời gian. Hãy thử lại.';
          return;
        }
        // Preserve the existing behavior for completed native failures and
        // for checks without a validated mandatory policy.
        _offer = null;
        _ready = false;
        _progress = null;
        _message = _manualChecking ? 'Không kiểm tra được bản cập nhật. Hãy thử lại.' : null;
      });
    } finally {
      if (mounted) setState(() { _checking = false; _manualChecking = false; });
    }
  }

  Future<void> _download() async {
    final offer = _offer;
    if (_busy || offer == null) return;
    setState(() {
      _downloading = true;
      _progress = 0;
      _message = null;
    });
    bool changed = false;
    try {
      await _client.download(offer, (value) {
        if (mounted && _downloading && _offer?.key == offer.key) {
          setState(() => _progress = value.clamp(0.0, 1.0).toDouble());
        }
      });
      if (!mounted) return;
      setState(() {
        _ready = true;
        _progress = 1;
      });
    } catch (error) {
      if (!mounted) return;
      changed = error is PlatformException && error.code == 'release_changed';
      setState(() {
        _message = changed
            ? 'Đã có thay đổi bản phát hành. Đang kiểm tra lại.'
            : 'Tải chưa thành công. Bấm tải lại để tiếp tục.';
        _ready = false;
      });
    } finally {
      if (mounted) setState(() => _downloading = false);
    }
    if (changed && mounted) await _check(manual: true);
  }

  Future<void> _install() async {
    final offer = _offer;
    if (_busy || !_ready || offer == null) return;
    setState(() {
      _installing = true;
      _message = null;
    });
    bool changed = false;
    try {
      final status = await _client.install(offer);
      if (!mounted) return;
      setState(() {
        _message = status == 'permission'
            ? 'Cho phép ứng dụng này cài bản cập nhật, quay lại rồi bấm Cài đặt.'
            : 'Xác nhận cài đặt trong trình cài đặt Android.';
      });
    } catch (error) {
      if (!mounted) return;
      changed = error is PlatformException && error.code == 'release_changed';
      setState(() {
        _message = 'Không cài được bản cập nhật. Kiểm tra hoặc tải lại.';
        _ready = false;
      });
    } finally {
      if (mounted) setState(() => _installing = false);
    }
    if (changed && mounted) await _check(manual: true);
  }

  Widget _panel(UpdateOffer offer, {required bool full}) {
    final color = Theme.of(context).colorScheme;
    return Card(
      margin: const EdgeInsets.all(12),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              full ? 'Cần cập nhật để tiếp tục' : 'Có bản cập nhật mới',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            Text('Phiên bản ${offer.versionName}'),
            if (offer.notes.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(offer.notes, maxLines: full ? 12 : 3, overflow: TextOverflow.ellipsis),
            ],
            if (_downloading) ...[
              const SizedBox(height: 12),
              LinearProgressIndicator(value: _progress),
              Text('Đang tải ${((_progress ?? 0) * 100).round()}%'),
            ],
            if (_message != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(_message!, style: TextStyle(color: color.onSurfaceVariant)),
              ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                FilledButton(
                  onPressed: _busy ? null : (_ready ? _install : _download),
                  child: Text(_ready ? 'Cài đặt' : 'Tải cập nhật'),
                ),
                TextButton(
                  onPressed: _busy ? null : () => _check(manual: true),
                  child: const Text('Kiểm tra lại'),
                ),
                if (!full)
                  TextButton(
                    // Hiding an optional offer does not cancel a native
                    // download/install or make the offer mandatory.
                    onPressed: () => setState(() => _dismissed = offer.key),
                    child: const Text('Để sau'),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _checkPanel() => Card(
    margin: const EdgeInsets.all(12),
    child: Padding(padding: const EdgeInsets.all(16), child: Column(
      mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Cập nhật ứng dụng', style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 12),
        if (_checking) ...[
          const LinearProgressIndicator(),
          const Text('Đang kiểm tra…'),
          TextButton(
            onPressed: () => setState(() {
              _manualChecking = false;
              _dismissed = _offer?.key;
              _message = null;
            }),
            child: const Text('Đóng'),
          ),
        ] else ...[
          Text(_message ?? ''),
          const SizedBox(height: 8),
          Wrap(spacing: 8, children: [
            TextButton(onPressed: () => _check(manual: true), child: const Text('Kiểm tra lại')),
            TextButton(onPressed: () => setState(() => _message = null), child: const Text('Đóng')),
          ]),
        ],
      ],
    )),
  );

  Future<void> _openPlay() async {
    try {
      await const NativeChannel('vn.tando/app_update').invokeMapMethod<Object?, Object?>('openStore');
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content: Text('Không mở được CH Play. Hãy mở cửa hàng để cập nhật.')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_play) return widget.builder(context, _openPlay);
    if (!_enabled) return widget.builder(context, null);
    final offer = _offer;
    final required = _required && offer != null;
    Widget? panel;
    if (required) {
      panel = _panel(offer, full: true);
    } else if (_manualChecking) {
      panel = _checkPanel();
    } else if (offer != null && _dismissed != offer.key) {
      panel = _panel(offer, full: false);
    } else if (offer == null && _message != null) {
      panel = _checkPanel();
    }
    final visible = panel != null;
    final shell = widget.builder(context, _busy ? null : () => _check(manual: true));
    // Never insert a variable-height update panel into the authenticated
    // body or login form. Keep their constraints and state unchanged.
    return Stack(fit: StackFit.expand, children: [
      ExcludeFocus(excluding: visible, child: ExcludeSemantics(
        excluding: visible,
        child: IgnorePointer(ignoring: visible, child: shell),
      )),
      if (visible)
        Positioned.fill(
          child: BlockSemantics(
            child: Stack(
              fit: StackFit.expand,
              children: [
                ModalBarrier(
                  dismissible: false,
                  color: required ? Theme.of(context).colorScheme.surface : Colors.black54,
                ),
                SafeArea(
                  child: Center(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.all(12),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 480),
                        child: panel,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
    ]);
  }
}
