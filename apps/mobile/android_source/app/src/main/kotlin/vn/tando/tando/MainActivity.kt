package vn.tando.tando

import android.content.Intent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var updater: NativeUpdater? = null
    private var authSession: AuthSession? = null
    private var deliveryLocation: DeliveryLocation? = null
    private var catalogImage: CatalogImagePicker? = null
    private var push: PushBridge? = null
    private var utility: UtilityBridge? = null
    private var npp: CustomerRouteBridge? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        utility = UtilityBridge(this, MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "vn.tando/ui")).also { it.bind() }
        authSession = AuthSession(this, MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger, "vn.tando/auth_session"
        )).also { it.bind() }
        if (packageName == BuildConfig.FBMN_ADMIN_APPLICATION_ID) {
            catalogImage = CatalogImagePicker(this, MethodChannel(
                flutterEngine.dartExecutor.binaryMessenger, "vn.tando/catalog_image"
            )).also { it.bind() }
        }
        if (packageName == "vn.fbmn.order") {
            npp = CustomerRouteBridge(this, MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "vn.fbmn/npp")).also { it.bind() }
            deliveryLocation = DeliveryLocation(this, MethodChannel(
                flutterEngine.dartExecutor.binaryMessenger, "vn.tando/delivery_location"
            )).also { it.bind() }
        }
        push = PushBridge(this, MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "vn.tando/push")).also { it.bind() }
        if ((packageName == BuildConfig.FBMN_ADMIN_APPLICATION_ID && !BuildConfig.FBMN_PLAY_BUILD) ||
            (packageName == "vn.fbmn.order" && BuildConfig.FBMN_PLAY_BUILD)) {
            updater = NativeUpdater(this, MethodChannel(
                flutterEngine.dartExecutor.binaryMessenger, "vn.tando/app_update"
            )).also { it.bind() }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        deliveryLocation?.permissionsResult(requestCode)
        push?.permissionsResult(requestCode)
    }

    @Deprecated("Activity result API used for Android 6 compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        catalogImage?.activityResult(requestCode, resultCode, data)
        utility?.activityResult(requestCode, resultCode, data)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        npp?.receive(intent)
    }

    override fun onStop() {
        deliveryLocation?.cancel()
        super.onStop()
    }

    override fun onDestroy() {
        npp?.unbind()
        npp = null
        utility?.unbind()
        utility = null
        push?.unbind()
        push = null
        catalogImage?.unbind()
        catalogImage = null
        deliveryLocation?.unbind()
        deliveryLocation = null
        authSession?.unbind()
        authSession = null
        updater?.unbind()
        updater = null
        super.onDestroy()
    }
}
