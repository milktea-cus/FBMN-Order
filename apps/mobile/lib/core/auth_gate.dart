import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'ui_feedback.dart';
import 'brand_logo.dart';
import 'notification_panel.dart';
import 'glass_surface.dart';
import 'platform/auth_viewport_stub.dart'
    if (dart.library.js_interop) 'platform/auth_viewport_web.dart';

typedef AuthenticatedBuilder = Widget Function(
  AuthAccount account, String token, AuthApi api, VoidCallback logout,
  ValueChanged<AuthFailure> sessionError,
);

enum _Mode { login, signup, verify, forgot, reset }

class AuthGate extends StatefulWidget {
  const AuthGate({super.key, required this.admin, required this.api,
    required this.store, required this.builder, this.checkUpdate,this.nppName,this.nppLogoKey,this.onChangeNpp,this.beforeChangeNpp,
    this.viewportWatch = watchAuthViewport});

  final bool admin;
  final AuthApi api;
  final SessionStore store;
  final AuthenticatedBuilder builder;
  final VoidCallback? checkUpdate;
  final String? nppName,nppLogoKey;
  final VoidCallback? onChangeNpp;
  final Future<void> Function()? beforeChangeNpp;
  final VoidCallback Function(void Function(double, double)) viewportWatch;

  @override
  State<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends State<AuthGate> with WidgetsBindingObserver {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _name = TextEditingController();
  final _otp = TextEditingController();
  final _form = GlobalKey<FormState>();
  _Mode _mode = _Mode.login;
  AuthAccount? _account;
  String? _token;
  SessionManager? _scope;
  bool _backgrounded = false;
  String? _message;
  bool _busy = true;
  bool _showPassword = false;
  bool _locked = false;
  bool _mustClear = false;
  bool _revalidating = false;
  bool _resumeRejected = false;
  bool _nppSwitchPending = false, _browserSuperseded = false;
  OverlayEntry? _resumeOverlay;
  (double, double)? _visibleViewport;
  late final VoidCallback _stopViewportWatch;

  String get _role => widget.admin ? 'ADMIN' : 'CUSTOMER';
  String get _title => widget.admin ? 'FBMN Sales' : widget.nppName??'FBMN Order';
  String get _sessionPath => widget.admin ? '/api/v1/admin/session' : '/api/v1/me';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _stopViewportWatch = widget.viewportWatch(_viewportChanged);
    _restore();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stopViewportWatch();
    _removeResumeOverlay();
    // Fence late requests without deleting a valid credential on app shutdown.
    _scope?.close();
    _email.dispose();
    _password.dispose();
    _name.dispose();
    _otp.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Mask the signed-out password as soon as the app loses focus.
    // Keep authenticated session revalidation limited to real backgrounding.
    if (state != AppLifecycleState.resumed && _showPassword) {
      setState(() => _showPassword = false);
    }
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      _backgrounded = true;
      _scope?.pause();
    } else if (state == AppLifecycleState.resumed &&
        (_backgrounded || _revalidating) && !_busy && _scope != null) {
      _backgrounded = false;
      _revalidateResume();
    }
  }

  void _viewportChanged(double top, double bottom) {
    if (!mounted || !top.isFinite || !bottom.isFinite || top < 0 || bottom < top) return;
    final previous = _visibleViewport;
    final next = (top, bottom);
    if (previous == next) return;
    // Remember the geometry for logout but never relayout authenticated pages.
    if (_account != null) {
      _visibleViewport = next;
      return;
    }
    setState(() => _visibleViewport = next);
    if (previous != null && bottom - top >= previous.$2 - previous.$1 &&
        top == previous.$1) {
      return;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _account != null || _locked) return;
      final field = FocusManager.instance.primaryFocus?.context;
      if (field == null || !field.mounted ||
          field.findAncestorWidgetOfExactType<Form>()?.key != _form) {
        return;
      }
      // The embedded engine doesn't report the iOS keyboard inset, so the
      // usual EditableText caret scroll may not run after the viewport shrinks.
      // Compact mode can move the field above the old scroll position.
      // Explicit alignment allows scrolling in either direction.
      Scrollable.ensureVisible(field, alignment: 0.5);
    });
  }

  Widget _authViewport(Widget Function(bool compact) child) =>
    SafeArea(child: LayoutBuilder(builder: (context, constraints) {
      final bounds = _visibleViewport;
      final maxHeight = constraints.maxHeight;
      // Bounds are relative to the Flutter host; the Scaffold body starts
      // below its standard AppBar. The outer web shell owns device safe areas.
      final top = bounds == null ? 0.0 :
        (bounds.$1 - kToolbarHeight).clamp(0.0, maxHeight).toDouble();
      final bottom = bounds == null ? maxHeight :
        (bounds.$2 - kToolbarHeight).clamp(top, maxHeight).toDouble();
      final height = bottom - top;
      final compact = bounds != null && height < 420;
      return Padding(padding: EdgeInsets.only(top: top), child: Align(
        alignment: Alignment.topCenter,
        child: SizedBox(height: height, width: double.infinity,
          child: Center(child: child(compact)))));
    }));

  void _removeResumeOverlay() {
    final overlay = _resumeOverlay;
    _resumeOverlay = null;
    if (overlay != null) { overlay.remove(); overlay.dispose(); }
  }

  void _closeDialogs() => Navigator.maybeOf(context, rootNavigator: true)?.popUntil((route) => route.isFirst);

  Widget _resumeCover() => BlockSemantics(child: Material(
    color: Theme.of(context).colorScheme.surface,
    child: SafeArea(child: Center(child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 360),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(_busy ? Icons.lock_clock_outlined : Icons.cloud_off_outlined, size: 40),
          const SizedBox(height: 12),
          Text(_busy ? 'Đang kiểm tra phiên' : 'Chưa xác nhận được phiên',
            style: Theme.of(context).textTheme.titleLarge, textAlign: TextAlign.center),
          const SizedBox(height: 8),
          Text(_busy ? 'Nội dung đang được giữ nguyên.' :
            (_message ?? 'Không thể kết nối. Nội dung đang nhập vẫn được giữ.'),
            textAlign: TextAlign.center),
          const SizedBox(height: 12),
          if (_busy) const LinearProgressIndicator()
          else ...[
            FilledButton(onPressed: _revalidateResume, child: const Text('Thử lại')),
            TextButton(onPressed: () => _logout(), child: const Text('Đăng xuất')),
          ],
        ]),
      ),
    ))),
  ));

  void _showResumeOverlay() {
    if (_resumeOverlay != null) {
      _resumeOverlay!.markNeedsBuild();
      return;
    }
    final overlay = Overlay.maybeOf(context, rootOverlay: true);
    if (overlay == null) return;
    FocusManager.instance.primaryFocus?.unfocus();
    final entry = OverlayEntry(opaque: true, builder: (_) => Positioned.fill(
      child: FocusScope(autofocus: true, child: _resumeCover()),
    ));
    _resumeOverlay = entry;
    overlay.insert(entry);
  }

  // Fail closed on a genuine background/resume, but keep the entire authenticated
  // tree and open dialogs alive on a transient outage. No recheck for inactive-only
  // focus changes. A single check controls access and the retry cover.
  Future<void> _revalidateResume() async {
    final account = _account;
    final scope = _scope;
    if (!mounted || _busy || account == null || scope == null) return;
    scope.pause();
    setState(() { _busy = true; _revalidating = true; _resumeRejected = false; _message = null; });
    _showResumeOverlay();
    try {
      final confirmed = await scope.validate(_sessionPath, account);
      if (_resumeRejected) throw const AuthFailure('unauthorized', 401);
      if (!mounted) return;
      _account = confirmed;
      _locked = false;
      _revalidating = false;
      final state = WidgetsBinding.instance.lifecycleState;
      if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
        _backgrounded = true;
      } else {
        _backgrounded = false;
        scope.allow();
      }
    } catch (error) {
      if (!mounted) return;
      final rejected = _resumeRejected || scope.invalidated ||
          (error is AuthFailure && error.invalidSession);
      _message = _resumeRejected ? const AuthFailure('unauthorized', 401).message : authMessage(error);
      _locked = true;
      if (rejected) {
        // Credential invalidation takes priority over route cleanup. Keep the
        // cover in place until both the scope and secure storage are cleared.
        try {
          await _wipe();
          _locked = false;
        } catch (_) {
          _message = const AuthFailure('storage').message;
        } finally {
          if (mounted) _closeDialogs();
          _revalidating = false;
        }
      } else {
        // No token deletion, no route pop and no remount. Retry can recover even
        // when the server/Keystore is temporarily unavailable.
        scope.lock();
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        if (_revalidating) {
          _resumeOverlay?.markNeedsBuild();
        } else {
          _removeResumeOverlay();
        }
      }
    }
  }

  bool _retryableConfirmation(AuthFailure error) =>
      const {'unavailable', 'auth_unavailable', 'service_unavailable'}.contains(error.code) &&
      const {0, 502, 503, 504}.contains(error.status);

  Future<(AuthAccount, String)> _validate(String token, {ValueChanged<String>? observe}) async {
    void recordCandidate(String value) {
      if (!validSessionToken(value) ||
          (widget.store is BrowserSessionStore && value != token)) {
        throw const AuthFailure('invalid_response');
      }
      observe?.call(value);
    }
    AuthReply reply;
    try {
      reply = await widget.api.call(_sessionPath, token: token);
    } on AuthFailure catch (error) {
      // A native error after authorization can include a renewed credential.
      // Track it for a bounded retry or cleanup, never persist it unconfirmed.
      final renewal = error.renewedToken;
      if (renewal != null && observe != null && !error.invalidSession &&
          error.status != 401 && error.status != 403) {
        recordCandidate(renewal);
      }
      if (error.status == 403 && error.code == 'forbidden') throw const AuthFailure('wrong_role', 403);
      rethrow;
    }
    final renewed = reply.token ?? token;
    recordCandidate(renewed);
    final account = AuthAccount.fromReply(reply);
    if (account.role != _role) throw const AuthFailure('wrong_role', 403);
    return (account, renewed);
  }

  // Login POST is never replayed. Retry only the exact candidate's live GET
  // check once on a transport/service outage, not on denial or malformed data.
  Future<(AuthAccount, String)> _confirmLogin(String token, AuthAccount expected,
      ValueChanged<String> observe) async {
    var current = token;
    for (var attempt = 0; ; attempt++) {
      try {
        final result = await _validate(current, observe: (value) {
          current = value;
          observe(value);
        });
        if (result.$1.id != expected.id || result.$1.adminRole != expected.adminRole) throw const AuthFailure('invalid_response');
        return result;
      } on AuthFailure catch (error) {
        if (attempt != 0 || !_retryableConfirmation(error) || !mounted) rethrow;
        await Future<void>.delayed(const Duration(milliseconds: 250));
        if (!mounted) throw const AuthFailure('session_changed');
      }
    }
  }

  void _installSession(AuthAccount account, String token) {
    late final SessionManager scope;
    scope = SessionManager(widget.api, widget.store, token,
      priceAccess: account.priceAccess,
      staffScoped: account.isStaff,
      onPriceAccessChanged: () {
        if (!mounted || !identical(scope, _scope)) return;
        // Drop price-bearing screens and open dialogs on permission changes.
        _closeDialogs();
        setState(() {});
      },
      onInvalid: (error) => _sessionError(scope, error),
      onStorageFailure: () {
        if (mounted && identical(scope, _scope) && !_busy) _revalidateResume();
      });
    _scope = scope;
    _account = account;
    _token = token;
    final state = WidgetsBinding.instance.lifecycleState;
    _backgrounded = state == AppLifecycleState.paused || state == AppLifecycleState.hidden;
    if (_backgrounded) scope.pause();
  }

  void _sessionError(SessionManager scope, AuthFailure error) {
    if (!mounted || !identical(_scope, scope) || !error.invalidSession) return;
    scope.lock();
    if (_revalidating && _busy) {
      _resumeRejected = true;
    } else {
      _logout(message: error.message);
    }
  }

  // Read only the edge's noncredential sign-in identity. No Neon request is
  // needed to select the exact cookie, even during an upstream outage.
  Future<String?> _browserTarget({bool requireCleanup=false}) async {
    final reply = await widget.api.call('/api/v1/auth/session');
    final target = reply.data['session'];
    if (target == null && reply.data.containsKey('session')) {
      if(requireCleanup&&reply.data['offlineCleanupConfirmed']!=true){
        throw const AuthFailure('offline_cleanup_pending');
      }
      return null;
    }
    if (target is! String || browserAccountId(target) == null) {
      throw const AuthFailure('invalid_response');
    }
    return target;
  }

  Future<void> _browserLogout(BrowserSessionStore store, String handle,
      {bool explicitBrowserClear = false}) async {
    _mustClear = true;
    await store.beginLogout(handle);
    await store.clear();
    // The browser bridge fences and verifies local offline cleanup under the
    // cookie lock, and reports failure until the purge commits.
    // The HttpOnly cookie can only be cleared by the same-origin server.
    // Do not report logout success if the browser could not reach it.
    final reply = await widget.api.call('/api/v1/auth/logout', method: 'POST', body: {}, token: handle);
    if (reply.data['ok'] != true ||
        !const {'expired', 'absent', 'superseded'}.contains(reply.data['outcome'])) {
      throw const AuthFailure('session_check');
    }
    await store.finishLogout(allowUnavailable: explicitBrowserClear);
    _browserSuperseded = reply.data['outcome']=='superseded';
    _mustClear = false;
  }

  Future<void> _revoke(String? token) async {
    if (token == null) return;
    try {
      final store = widget.store;
      if (store is BrowserSessionStore) {
        await _browserLogout(store, token);
      } else {
        await widget.api.call('/api/v1/auth/logout', method: 'POST', body: {}, token: token);
      }
    } catch (_) {
      // Native local access ends even if provider revocation is unavailable.
      // Browser logout stays locked and retryable until the proxy responds.
    }
  }

  Future<void> _wipe({bool explicitBrowserClear = false}) async {
    final scope = _scope;
    final stored = _token;
    _scope = null;
    _account = null;
    _token = null;
    _mustClear = true;
    _browserSuperseded = false;
    final store = widget.store;
    // An explicit device clear from the locked screen can select the cookie
    // currently presented by the edge. Ordinary live-scope logout and
    // automatic recovery remain bound to the original generation.
    final selectCurrent = explicitBrowserClear && scope == null;
    if(store is BrowserSessionStore&&!selectCurrent&&stored!=null&&browserAccountId(stored)!=null){
      await store.beginLogout(stored);
    }
    await scope?.close(forSignOut: true);
    if (store is BrowserSessionStore) {
      var handle = selectCurrent ? browserRestoreHandle :
          stored!=null&&browserAccountId(stored)!=null ? stored :
          store.pendingLogout ?? stored ?? browserRestoreHandle;
      if (handle == browserRestoreHandle) {
        // No automatic retry may acquire a NEW logout target. Only an explicit
        // device-clear action can select the currently presented cookie.
        if (!explicitBrowserClear) throw const AuthFailure('session_check');
        // Persist a blocked (NOT authorized-to-logout) marker so reloading
        // this tab cannot silently restore after a failed explicit clear.
        await store.beginLogout(browserRestoreHandle);
        await store.clear();
        final target = await _browserTarget(requireCleanup:true);
        if (target == null) {
          await store.clear();
          await store.finishLogout(allowUnavailable: true);
          _mustClear = false;
          return;
        }
        handle = target;
      }
      await store.beginLogout(handle);
      await store.clear();
      // No late authenticated response may restore a cookie after sign-out.
      await scope?.drainSignOutTokens();
      await _browserLogout(store, handle, explicitBrowserClear: explicitBrowserClear);
      if(explicitBrowserClear&&_browserSuperseded){
        // Another tab replaced the selected cookie. Do not claim the device
        // is clear or silently target that replacement. Ask for a new action.
        _mustClear=true;
        await store.beginLogout(browserRestoreHandle);
        throw const AuthFailure('session_check');
      }
      return;
    }
    try {
      // Clear local access before waiting for any outstanding network response.
      await widget.store.clear();
      _mustClear = false;
    } finally {
      final tokens = scope == null
          ? <String>[?stored]
          : await scope.drainSignOutTokens();
      if (tokens.isNotEmpty) {
        final first = tokens.first;
        final latest = !_mustClear && supportsNativeAuth(widget.api)
            ? await PushDevice.revoke(widget.api, first)
            : first;
        // Device cleanup may itself renew the credential. Use that replacement
        // plus any other distinct in-flight candidates, without persisting any.
        await Future.wait(<String>{latest, ...tokens.skip(1)}.map(_revoke));
      }
    }
  }

  Future<void> _restore() async {
    if (!mounted) return;
    setState(() {
      _busy = true;
      _account = null;
      _locked = true;
      _message = null;
    });
    try {
      final store = widget.store;
      if(_nppSwitchPending){
        await _wipe();
        if(mounted)widget.onChangeNpp?.call();
        return;
      }
      if (_mustClear || (store is BrowserSessionStore && store.pendingLogout != null)) await _wipe();
      // Clean other exact-generation intents before allowing a fresh restore.
      // A superseded logout must never delete a replacement cookie.
      if(store is BrowserSessionStore){
        var superseded=_browserSuperseded;
        while(store.pendingLogout!=null){
          await _wipe();
          superseded=_browserSuperseded;
        }
        if(superseded){
          final replacement=await _browserTarget();
          if(replacement!=null)await store.write(replacement);
        }
      }
      var token = await widget.store.read();
      if (token != null) {
        _token = token;
        if (store is BrowserSessionStore && token == browserRestoreHandle) {
          final target = await _browserTarget();
          if (target == null) {
            await store.clear();
            _token = null;
            _locked = false;
            return;
          }
          _token = target;
          await rotateSession(store, token, target);
          token = target;
        }
        try {
          final (account, renewed) = await _validate(token);
          if (renewed != token) await rotateSession(widget.store, token, renewed);
          if (mounted) _installSession(account, renewed);
        } on AuthFailure catch (error) {
          if (!error.invalidSession) rethrow;
          await _wipe();
          _message = error.message;
        }
      }
      _locked = false;
    } catch (error) {
      _message = authMessage(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _logout({String? message}) async {
    if (_busy || !mounted) return;
    _closeDialogs();
    setState(() {
      _busy = true;
      _locked = true;
      _revalidating = false;
      _account = null;
      _password.clear();
      _otp.clear();
      _mode = _Mode.login;
      _showPassword = false;
      _message = message;
    });
    _removeResumeOverlay();
    try {
      await _wipe(explicitBrowserClear: message == null);
      if(_nppSwitchPending){if(mounted)widget.onChangeNpp?.call();return;}
      _locked = false;
    } catch (error) {
      _message = authMessage(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _changeNpp() async {
    if(!mounted||_busy||widget.onChangeNpp==null)return;
    if(_nppSwitchPending){await _restore();return;}
    final checkout=_scope?.checkoutAttempt;
    if(checkout?.pending!=null||checkout?.sending==true){
      tandoToast(context,'Hãy kiểm tra kết quả đơn đang gửi trước khi đổi nơi đặt hàng.',error:true);
      return;
    }
    final yes=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Đổi nơi đặt hàng?'),
      content:const Text('Ứng dụng sẽ đăng xuất khỏi nơi đặt hàng hiện tại và xóa phiên, giỏ nháp và bộ nhớ tạm trên thiết bị. Giỏ online và các đơn đã gửi vẫn thuộc nơi đặt hàng cũ, không chuyển sang nơi mới.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Hủy')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Đổi nơi đặt hàng'))]));
    if(!mounted||yes!=true||_busy)return;
    final switchingScope=_scope;
    final attempt=switchingScope?.checkoutAttempt;
    if(attempt!=null&&!attempt.tryFenceForSwitch()){
      tandoToast(context,'Hãy kiểm tra kết quả đơn đang gửi trước khi đổi nơi đặt hàng.',error:true);
      return;
    }
    _closeDialogs();
    switchingScope?.pause();
    setState((){
      _busy=true;
      _revalidating=switchingScope!=null;
      _resumeRejected=false;
    });
    if(switchingScope!=null)_showResumeOverlay();
    var prepared=false;
    try{
      await widget.beforeChangeNpp?.call();
      if(!mounted)return;
      prepared=true;
      _nppSwitchPending=true;
      // The admission fence prevents a new pending order throughout preparation.
      setState((){_locked=true;_account=null;_revalidating=false;});
      _removeResumeOverlay();
      await _wipe();
      if(mounted)widget.onChangeNpp!();
    }catch(error){
      if(mounted){
        setState(()=>_message=authMessage(error));
        if(!prepared)tandoToast(context,'Chưa thể lưu trạng thái đổi nơi đặt hàng. Hãy thử lại.',error:true);
      }
    }finally{
      if(!prepared)attempt?.releaseSwitchFence();
      if(mounted){
        setState(()=>_busy=false);
        // A failed preparation may have deferred a foreground check (or an
        // invalidation/renewal failure). Keep the scope blocked and its UI
        // covered until fresh validation, never unpause without checking.
        if(!prepared&&switchingScope!=null&&identical(_scope,switchingScope)&&_account!=null){
          final state=WidgetsBinding.instance.lifecycleState;
          if(state==AppLifecycleState.paused||state==AppLifecycleState.hidden){
            _backgrounded=true;
            _resumeOverlay?.markNeedsBuild();
          }else{
            await _revalidateResume();
          }
        }
      }
    }
  }

  void _switch(_Mode mode, {String? message}) {
    if (!mounted) return;
    setState(() {
      _mode = mode;
      _showPassword = false;
      _message = null;
      _password.clear();
      _otp.clear();
    });
    if (message != null) {
      tandoToast(context, message);
    }
  }

  Future<void> _submit() async {
    if (_busy) return;
    if (_showPassword) setState(() => _showPassword = false);
    if (!_form.currentState!.validate()) return;
    final email = _email.text.trim();
    final password = _password.text;
    final otp = _otp.text.trim();
    final name = _name.text.trim();
    final mode = _mode;
    setState(() { _busy = true; _message = null; _showPassword = false; });
    String? candidate;
    try {
      switch (mode) {
        case _Mode.login:
          final reply = await widget.api.call(widget.admin?'/api/v1/auth/admin-login':'/api/v1/auth/login', method: 'POST',
              body: {'email': email, 'password': password});
          final initial = reply.token;
          candidate = initial;
          if (initial == null || !validSessionToken(initial)) {
            throw const AuthFailure('invalid_response');
          }
          final account = AuthAccount.fromReply(reply);
          if (account.role != _role) throw const AuthFailure('wrong_role', 403);
          if (!mounted) throw const AuthFailure('session_changed');
          _password.clear();
          final (confirmed, renewed) = await _confirmLogin(initial, account, (value) => candidate = value);
          candidate = renewed;
          if (!mounted) throw const AuthFailure('session_changed');
          try {
            await widget.store.write(renewed);
          } catch (_) {
            // Revoke the known candidate, never discover a replacement cookie.
            if (widget.store is BrowserSessionStore) _token = renewed;
            await _wipe();
            throw const AuthFailure('storage');
          }
          if (mounted) {
            _installSession(confirmed, renewed);
          }
          candidate = null;
        case _Mode.signup:
          await widget.api.call(widget.admin?'/api/v1/auth/staff-signup':'/api/v1/auth/signup', method: 'POST',
              body: {'email': email, 'password': password, 'name': name});
          _switch(_Mode.verify, message: 'Kiểm tra email để nhận mã OTP.');
        case _Mode.verify:
          await widget.api.call('/api/v1/auth/verify-email', method: 'POST',
              body: {'email': email, 'otp': otp});
          _switch(_Mode.login, message: 'Email đã được xác thực. Mời đăng nhập.');
        case _Mode.forgot:
          await widget.api.call('/api/v1/auth/forgot-password', method: 'POST', body: {'email': email});
          _switch(_Mode.reset, message: 'Nếu tài khoản hợp lệ, mã đặt lại đã được gửi.');
        case _Mode.reset:
          await widget.api.call('/api/v1/auth/reset-password', method: 'POST',
              body: {'email': email, 'otp': otp, 'password': password});
          _switch(_Mode.login, message: 'Đã đặt lại mật khẩu. Mời đăng nhập.');
      }
    } catch (error) {
      await _revoke(candidate);
      if (!mounted) return;
      if (_mustClear) _locked = true;
      if (mode == _Mode.login && error is AuthFailure && error.code == 'email_not_verified') {
        _switch(_Mode.verify, message: error.message);
      } else {
        if (_locked || (error is AuthFailure && error.code == 'wrong_role')) {
          _message = authMessage(error);
        } else {
          tandoToast(context, authMessage(error), error: true);
        }
        _password.clear();
        _otp.clear();
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _input(TextEditingController controller, String label, {
    bool secret = false, TextInputType? keyboard, String? Function(String?)? validator,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextFormField(
      controller: controller,
      enabled: !_busy,
      obscureText: secret && !_showPassword,
      // Revealing is for visual verification, not exporting credentials.
      // Keep the normal masked-field paste behavior when hidden.
      enableInteractiveSelection: !secret || !_showPassword,
      autocorrect: !secret,
      enableSuggestions: !secret,
      keyboardType: keyboard,
      decoration: InputDecoration(labelText: label, border: const OutlineInputBorder(),
        suffixIcon: secret ? IconButton(
          tooltip: _showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu',
          onPressed: _busy ? null : () => setState(() => _showPassword = !_showPassword),
          icon: Icon(_showPassword ? Icons.visibility_off_outlined : Icons.visibility_outlined),
        ) : null),
      validator: validator ?? (v) => v == null || v.trim().isEmpty ? 'Vui lòng nhập thông tin' : null,
    ),
  );

  @override
  Widget build(BuildContext context) {
    final account = _account;
    final scope = _scope;
    if (account != null && scope != null) {
      return NppSwitchScope(change:widget.onChangeNpp==null?null:_changeNpp,child:Stack(fit: StackFit.expand, children: [
        Offstage(offstage: _revalidating || _locked, child: TickerMode(
          enabled: !_revalidating && !_locked,
          child: ExcludeFocus(excluding: _revalidating || _locked,
            child: widget.builder(account, scope.handle, scope,
              () => _logout(), (error) => _sessionError(scope, error)),
          ),
        )),
        // In the unlikely absence of a root overlay, still hide protected content.
        if ((_revalidating || _locked) && _resumeOverlay == null) _resumeCover(),
      ]));
    }
    final mode = _mode;
    final title = switch (mode) {
      _Mode.login => 'Đăng nhập',
      _Mode.signup => widget.admin?'Đăng ký theo lời mời':'Đăng ký',
      _Mode.verify => 'Xác thực email',
      _Mode.forgot => 'Quên mật khẩu',
      _Mode.reset => 'Đặt lại mật khẩu',
    };
    return Scaffold(
      appBar: AppBar(title: widget.admin ? null : Text(_title), backgroundColor: Colors.transparent,
        surfaceTintColor: Colors.transparent, elevation: 0, scrolledUnderElevation: 0,
        flexibleSpace: const GlassSurface(radius: 0), actions: [
        if(widget.onChangeNpp!=null)IconButton(tooltip:'Đổi nơi đặt hàng',onPressed:_busy?null:_changeNpp,icon:const Icon(Icons.swap_horiz)),
        if (widget.checkUpdate != null)
          IconButton(tooltip: 'Kiểm tra cập nhật', onPressed: widget.checkUpdate,
              icon: const Icon(Icons.system_update_outlined)),
      ]),
      body: Stack(fit: StackFit.expand, children: [
        if (widget.admin || (mode == _Mode.login && !_locked))
          LoginBackdrop(admin: widget.admin),
        _authViewport((compact) => SingleChildScrollView(
        padding: EdgeInsets.all(compact ? 8 : 16),
        child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 440),
          child: GlassSurface(opacity: .92, radius: 24, child: Padding(
            padding: EdgeInsets.all(compact ? 12 : 18),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (!compact) ...[
              Center(child: widget.nppLogoKey!=null?NppBrandLogo(logoKey:widget.nppLogoKey,size:64):TandoBrandLogo(admin: widget.admin, size: widget.admin ? 72 : 64,
                width: widget.admin ? 240 : null)),
              const SizedBox(height: 12),
            ],
            Text(_locked ? 'Kiểm tra phiên đăng nhập' : title,
                style: compact ? Theme.of(context).textTheme.titleLarge :
                  Theme.of(context).textTheme.headlineSmall, textAlign: TextAlign.center),
            SizedBox(height: compact ? 8 : 16),
            if (_message != null) ...[
              Text(_message!, textAlign: TextAlign.center),
              const SizedBox(height: 12),
            ],
            if (_busy) const LinearProgressIndicator(),
            if (_locked) ...[
              FilledButton(onPressed: _busy ? null : _restore, child: const Text('Thử lại')),
              TextButton(onPressed: _busy ? null : () => _logout(),
                  child: const Text('Xóa phiên trên thiết bị')),
            ] else Form(key: _form, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (widget.admin) const Padding(padding: EdgeInsets.only(bottom: 12),
                child: Text('Chỉ dành cho tài khoản quản trị đã được cấp quyền.')),
              if (mode == _Mode.signup) _input(_name, 'Họ và tên'),
              _input(_email, 'Email', keyboard: TextInputType.emailAddress, validator: (v) =>
                  v != null && RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(v.trim())
                  ? null : 'Email không hợp lệ'),
              if (mode == _Mode.verify || mode == _Mode.reset)
                _input(_otp, 'Mã OTP (6 số)', keyboard: TextInputType.number,
                    validator: (v) => v != null && RegExp(r'^\d{6}$').hasMatch(v.trim()) ? null : 'Nhập mã 6 số'),
              if (mode == _Mode.login || mode == _Mode.signup || mode == _Mode.reset)
                _input(_password, 'Mật khẩu', secret: true, validator: (v) =>
                  v != null && v.length >= (mode == _Mode.login ? 1 : 8) && v.length <= 128
                  ? null : 'Kiểm tra độ dài mật khẩu'),
              FilledButton(onPressed: _busy ? null : _submit, child: Text(title)),
              if (mode == _Mode.verify)
                TextButton(onPressed: _busy ? null : () async {
                  // Resending does not require the OTP to have arrived already.
                  if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(_email.text.trim())) {
                    tandoToast(context, 'Email không hợp lệ', error: true);
                    return;
                  }
                  setState(() { _busy = true; _message = null; });
                  try {
                    await widget.api.call('/api/v1/auth/resend-verification', method: 'POST',
                        body: {'email': _email.text.trim()});
                    if (context.mounted) {
                      tandoToast(context, 'Nếu tài khoản hợp lệ, mã xác thực đã được gửi.');
                    }
                  } catch (error) {
                    if (context.mounted) {
                      tandoToast(context, authMessage(error), error: true);
                    }
                  } finally {
                    if (mounted) setState(() => _busy = false);
                  }
                }, child: const Text('Gửi lại mã OTP')),
              if (mode == _Mode.login) ...[
                if (!widget.admin)
                  TextButton(onPressed: _busy ? null : () => _switch(_Mode.signup), child: const Text('Tạo tài khoản'))
                else TextButton(onPressed: _busy ? null : () => _switch(_Mode.signup), child: const Text('Đăng ký theo lời mời')),
                TextButton(onPressed: _busy ? null : () => _switch(_Mode.verify), child: const Text('Xác thực email bằng OTP')),
                TextButton(onPressed: _busy ? null : () => _switch(_Mode.forgot), child: const Text('Quên mật khẩu?')),
              ] else TextButton(onPressed: _busy ? null : () => _switch(_Mode.login), child: const Text('Về đăng nhập')),
            ])),
          ]))),
        ),
      )),
      ]),
    );
  }
}

/// Expose only the AuthGate-fenced switch operation, never the raw router.
class NppSwitchScope extends InheritedWidget {
  const NppSwitchScope({super.key,required this.change,required super.child});
  final VoidCallback? change;
  static VoidCallback? of(BuildContext context)=>
    context.dependOnInheritedWidgetOfExactType<NppSwitchScope>()?.change;
  @override
  bool updateShouldNotify(NppSwitchScope oldWidget)=>oldWidget.change!=change;
}
