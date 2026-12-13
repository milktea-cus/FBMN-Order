import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'contact_panel.dart';
import 'home_admin_panel.dart';
import 'customer_home_panel.dart';
import 'ui_feedback.dart';
import 'account_panel.dart';
import 'admin_order_panel.dart';
import 'crm_panel.dart';
import 'staff_panel.dart';
import 'customer_invite_panel.dart';
import 'notification_panel.dart';
import 'auth_api.dart';
import 'auth_gate.dart';
import 'brand_logo.dart';
import 'npp_branding.dart';
import 'catalog_panel.dart';
import 'ordering_panel.dart';
import 'update_gate.dart';
import 'retained_tabs.dart';
import 'glass_surface.dart';
import 'count_badge.dart';
import 'catalog_images.dart';

enum AppChannel { admin, customer }

class TandoApp extends StatefulWidget {
  const TandoApp({super.key, required this.channel, this.authApi, this.sessionStore,
    this.updatesEnabled, this.appBuilder,this.nppName,this.nppImageOrigin,this.nppLogoKey,this.onChangeNpp,this.beforeChangeNpp,this.navigatorKey});
  final AppChannel channel;
  final AuthApi? authApi;
  final SessionStore? sessionStore;
  final bool? updatesEnabled;
  final TransitionBuilder? appBuilder;
  final String? nppName,nppImageOrigin,nppLogoKey;
  final VoidCallback? onChangeNpp;
  final Future<void> Function()? beforeChangeNpp;
  final GlobalKey<NavigatorState>? navigatorKey;

  @override
  State<TandoApp> createState() => _TandoAppState();
}

class _TandoAppState extends State<TandoApp> {
  late final AuthApi _api = widget.authApi ?? TandoAuthApi();
  late final SessionStore _store = widget.sessionStore ?? defaultSessionStore();

  @override
  void dispose() {
    final api = _api;
    if (widget.authApi == null && api is TandoAuthApi) api.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final admin = widget.channel == AppChannel.admin;
    return MaterialApp(
      title: admin ? 'FBMN Sales' : widget.nppName??'FBMN Order',
      navigatorKey:widget.navigatorKey,
      debugShowCheckedModeBanner: false,
      builder: (context,child){
        final content=widget.appBuilder?.call(context,child)??child??const SizedBox.shrink();
        return widget.nppImageOrigin==null?content:CatalogImageScope(origin:widget.nppImageOrigin!,child:content);
      },
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF7041B2),
        ),
        useMaterial3: true,
        inputDecorationTheme: const InputDecorationTheme(
          isDense:true,contentPadding:EdgeInsets.symmetric(horizontal:12,vertical:14),
          border:OutlineInputBorder(),
        ),
        cardTheme: const CardThemeData(elevation:0,margin:EdgeInsets.symmetric(vertical:4)),
        navigationBarTheme: const NavigationBarThemeData(height:68),
      ),
      // Browser auth is Customer-only. Admin remains native-only.
      home: kIsWeb && admin
          ? const _WebAdminNotice()
          : UpdateGate(
        // Customer is Play-distributed; only Admin uses the R2 update gate.
        enabled: admin ? widget.updatesEnabled : false,
        builder: (context, check) => AuthGate(
          admin: admin, api: _api,
          store: _store,
          checkUpdate: check,nppName:widget.nppName,nppLogoKey:widget.nppLogoKey,onChangeNpp:widget.onChangeNpp,beforeChangeNpp:widget.beforeChangeNpp,
          builder: (account, token, api, logout, sessionError) => _FoundationShell(
            key: ObjectKey(api), channel: widget.channel, account: account, token: token, api: api,
            logout: logout, sessionError: sessionError, checkUpdate: check,nppName:widget.nppName,nppLogoKey:widget.nppLogoKey,
          ),
        ),
      ),
    );
  }
}

class _WebAdminNotice extends StatelessWidget {
  const _WebAdminNotice();

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Center(child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 420),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const TandoBrandLogo(admin: true, size: 80),
          const SizedBox(height: 16),
          Text('FBMN Sales',
            style: Theme.of(context).textTheme.headlineSmall),
          const SizedBox(height: 12),
          const Text('Quản trị chỉ hỗ trợ ứng dụng Android.',
            textAlign: TextAlign.center),
        ]),
      ),
    ))),
  );
}

class _FoundationShell extends StatefulWidget {
  const _FoundationShell({
    super.key,
    required this.channel, required this.account, required this.token,
    required this.api, required this.logout, required this.sessionError,
    this.checkUpdate,this.nppName,this.nppLogoKey,
  });
  final AppChannel channel;
  final AuthAccount account;
  final String token;
  final AuthApi api;
  final VoidCallback logout;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback? checkUpdate;
  final String? nppName,nppLogoKey;

  @override
  State<_FoundationShell> createState() => _FoundationShellState();
}

class _FoundationShellState extends State<_FoundationShell> {
  int selected = 0;
  // Preserve navigation and exact-checkout access across permission changes.
  // Only the customer page stack is replaced to discard stale priced data.
  late bool cartOpen = widget.api is SessionManager &&
      (widget.api as SessionManager).checkoutAttempt.pending != null;
  String? targetOrderId;
  int orderSerial = 0;
  // Keep undelivered notification targets across a permission remount, but
  // never reopen one that the user has already seen or attempted to open.
  void consumeOrderTarget(String id,int serial) {
    if(targetOrderId==id && orderSerial==serial) targetOrderId=null;
  }
  OrderingClient get ordering => OrderingClient(widget.api, widget.token);
  void openCart() => setState(() => cartOpen = true);
  void openAccount() => setState(() { cartOpen = false; selected = 4; });
  void openOrders() => setState(() { cartOpen = false; selected = widget.channel == AppChannel.admin ? 1 : 3; targetOrderId = null; orderSerial++; });
  void openNotifiedOrder(String id) {
    final api=widget.api;
    if(api is SessionManager)api.invalidateReads({ReadDomain.orders,ReadDomain.history});
    setState(() {
      cartOpen = false; selected = widget.channel == AppChannel.admin ? 1 : 3;
      targetOrderId = id; orderSerial++;
    });
  }

  @override
  Widget build(BuildContext context) {
    final admin = widget.channel == AppChannel.admin;
    final staff = widget.account.isStaff;
    final adminClient = AdminOrderClient(widget.api,widget.token,staff:staff);
    final tabs = admin
        ? const [
            ('Tổng quan', Icons.dashboard_outlined),
            ('Đơn hàng', Icons.receipt_long_outlined),
            ('Khách hàng', Icons.people_outline),
            ('Sản phẩm', Icons.inventory_2_outlined),
            ('Cài đặt', Icons.settings_outlined),
          ]
        : const [
            ('Trang chủ', Icons.home_outlined),
            ('Sản phẩm', Icons.storefront_outlined),
            ('Đặt nhanh', Icons.flash_on_outlined),
            ('Đơn hàng', Icons.receipt_long_outlined),
            ('Tài khoản', Icons.person_outline),
          ];
    final scheme = Theme.of(context).colorScheme;
    final navigation = NavigationBar(
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      elevation: 0, indicatorColor: scheme.primaryContainer.withValues(alpha: .85),
      selectedIndex: selected,
      onDestinationSelected: (index) {
        if (!kIsWeb) HapticFeedback.selectionClick();
        setState(() { selected = index; cartOpen = false; });
      },
      destinations: [
        for (var i = 0; i < tabs.length; i++)
          NavigationDestination(icon: AnimatedScale(scale: selected == i ? 1.12 : 1,
            duration: const Duration(milliseconds: 160), child: Icon(tabs[i].$2)), label: tabs[i].$1),
      ],
    );
    final shell = Scaffold(
      backgroundColor: Colors.transparent,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        surfaceTintColor: Colors.transparent,
        elevation: 0, scrolledUnderElevation: 0,
        flexibleSpace: const GlassSurface(radius: 0),
        automaticallyImplyLeading: false,
        titleSpacing: admin ? 16 : 8,
        title: admin
          ? const TandoBrandLogo(admin: true, size: 44, width: 176)
          : CustomerNppHeader(api:widget.api,token:widget.token,
              fallbackName:widget.nppName,fallbackLogo:widget.nppLogoKey,
              refreshSerial:cartOpen?5:selected,sessionError:widget.sessionError,
              back:cartOpen?()=>setState(()=>cartOpen=false):null,
              actions:[
                NotificationBell(key: ValueKey(widget.account.id), api: widget.api, account: widget.account,
                  token: widget.token, sessionError: widget.sessionError, openOrder: openNotifiedOrder),
                ContactButton(api: widget.api, token: widget.token, sessionError: widget.sessionError),
                if(widget.api is SessionManager)
                  CartBadgeButton(session:widget.api as SessionManager,token:widget.token,
                    sessionError:widget.sessionError,onPressed:cartOpen?null:openCart)
                else IconButton(tooltip:'Giỏ hàng',icon:const Icon(Icons.shopping_cart_outlined),
                  onPressed:cartOpen?null:openCart),
              ]),
        actions: admin ? [
          NotificationBell(key: ValueKey(widget.account.id), api: widget.api, account: widget.account,
            token: widget.token, sessionError: widget.sessionError, openOrder: openNotifiedOrder),
        ] : null,
      ),
      // The update gate owns its own overlay; retained pages always occupy
      // the same body, regardless of update checks, offers or downloads.
      body: admin
                ? LazyPageStack(index:selected,pages:[
                    AdminOrdersPanel(client:adminClient,sessionError:widget.sessionError,
                      overview:true,openOrders:openOrders,overviewHeader:SalesOverviewCard(client:adminClient,
                        sessionError:widget.sessionError)),
                    AdminOrdersTabs(client:adminClient,
                      sessionError:widget.sessionError,initialOrderId:targetOrderId,orderSerial:orderSerial),
                    AdminCrmPanel(client:adminClient,sessionError:widget.sessionError,openOrder:openNotifiedOrder),
                    CatalogPanel(admin:true,readOnly:staff,api:widget.api,token:widget.token,sessionError:widget.sessionError),
                    ListView(padding:const EdgeInsets.all(12),children:[
                      Card(child:ListTile(leading:const CircleAvatar(child:Icon(Icons.admin_panel_settings_outlined)),
                        title:Text(staff?'Nhân viên':widget.account.adminRole=='OWNER'?'Chủ NPP':'Quản trị viên'),subtitle:Text(widget.account.email))),
                      const SizedBox(height:12),
                      if (widget.account.adminRole=='OWNER'||staff) Card(child:ListTile(
                        leading:const Icon(Icons.qr_code_2),title:const Text('Mời khách hàng'),
                        subtitle:const Text('Mã nhà phân phối, link và QR'),trailing:const Icon(Icons.chevron_right),
                        onTap:()=>Navigator.of(context).push<void>(MaterialPageRoute(builder:(_)=>CustomerInvitePanel(
                          api:widget.api,token:widget.token,sessionError:widget.sessionError))))),
                      if (!staff) ...[
                      if (widget.account.adminRole=='OWNER') Card(child:ListTile(
                        leading:const Icon(Icons.groups_outlined),title:const Text('Quản lý nhân viên'),
                        subtitle:const Text('Mời, khóa và phân công khách hàng'),trailing:const Icon(Icons.chevron_right),
                        onTap:()=>Navigator.of(context).push<void>(MaterialPageRoute(builder:(_)=>StaffManagementPanel(client:adminClient,sessionError:widget.sessionError))))),
                      Text('Thiết lập cửa hàng',style:Theme.of(context).textTheme.titleSmall),
                      if(widget.account.adminRole=='OWNER') Card(child:ListTile(
                        leading:const Icon(Icons.storefront_outlined),title:const Text('Nhận diện nhà phân phối'),
                        subtitle:const Text('Logo và tên hiển thị trên app khách'),trailing:const Icon(Icons.chevron_right),
                        onTap:()=>Navigator.of(context).push<void>(MaterialPageRoute(builder:(_)=>NppBrandingSettings(
                          api:widget.api,token:widget.token,sessionError:widget.sessionError))))),
                      Card(child:ContactSettings(api:widget.api,token:widget.token,sessionError:widget.sessionError)),
                      Card(child:ListTile(leading:const Icon(Icons.dashboard_customize_outlined),
                        title:const Text('Nội dung trang chủ'),subtitle:const Text('Banner, khuyến mãi, popup'),
                        trailing:const Icon(Icons.chevron_right),onTap:()=>Navigator.of(context).push<void>(
                          MaterialPageRoute(builder:(_)=>HomeAdminPanel(api:widget.api,token:widget.token,
                            sessionError:widget.sessionError))))),
                      ],
                      const SizedBox(height:12),
                      Text('Ứng dụng',style:Theme.of(context).textTheme.titleSmall),
                      Card(child:Column(children:[
                        ListTile(leading:const Icon(Icons.system_update_outlined),title:const Text('Kiểm tra cập nhật'),
                          trailing:const Icon(Icons.chevron_right),enabled:widget.checkUpdate!=null,onTap:widget.checkUpdate),
                        const Divider(height:1),
                        ListTile(leading:const Icon(Icons.logout),title:const Text('Đăng xuất'),onTap:widget.logout),
                      ])),
                    ]),
                  ])
                : LazyPageStack(
                    key: ValueKey(widget.api is SessionManager
                      ? (widget.api as SessionManager).priceAccessViewEpoch : 0),
                    index:cartOpen?5:selected,pages:[
                    CustomerHomePanel(key:ObjectKey(widget.api),api:widget.api,token:widget.token,
                      sessionError:widget.sessionError,openOrders:openOrders,
                      openOrder:openNotifiedOrder),
                    for(final quick in [false,true])
                      CatalogPanel(admin:false,quick:quick,api:widget.api,token:widget.token,
                        sessionError:widget.sessionError,onAdd:(items)async{
                          await ordering.add(items);
                          if(context.mounted)tandoToast(context,'Đã thêm vào giỏ hàng.');
                        }),
                    CustomerOrdersTabs(client:ordering,sessionError:widget.sessionError,
                      openCart:openCart,initialOrderId:targetOrderId,orderSerial:orderSerial,
                      onOrderTargetConsumed:consumeOrderTarget),
                    AccountPanel(account:widget.account,token:widget.token,api:widget.api,
                      logout:widget.logout,sessionError:widget.sessionError,checkUpdate:widget.checkUpdate,
                      nppName:widget.nppName,changeNpp:NppSwitchScope.of(context)),
                    CartPanel(client:ordering,sessionError:widget.sessionError,
                      openAccount:openAccount,openOrders:openOrders),
                  ]),
      bottomNavigationBar: GlassSurface(radius: 22, child: navigation),
    );
    // A shared purple-white backdrop, with blur bounded to chrome only.
    return DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(
      begin: Alignment.topLeft, end: Alignment.bottomRight,
      colors: [scheme.primaryContainer.withValues(alpha: .60), scheme.surface,
        scheme.secondaryContainer.withValues(alpha: .45)])), child: shell);
  }
}
