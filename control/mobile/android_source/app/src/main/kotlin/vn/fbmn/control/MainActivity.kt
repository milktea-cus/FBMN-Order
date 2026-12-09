package vn.fbmn.control

import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import android.os.PersistableBundle
import android.os.Handler
import android.os.Looper
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.view.WindowManager
import androidx.core.content.FileProvider
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID

class UpdateProvider : FileProvider()
class QrProvider : FileProvider()
class MainActivity : FlutterActivity() {
    private var updater: NativeUpdater? = null
    private var utilities: MethodChannel? = null
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Registry, owner identity, session and one-time pairing values must not
        // appear in Android task thumbnails, screenshots or backups.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        updater = NativeUpdater(this,MethodChannel(messenger,"vn.fbmn.control/update")).also { it.bind() }
        utilities = MethodChannel(messenger,"vn.fbmn.control/tools").also { channel ->
            channel.setMethodCallHandler { call,result ->
                try {
                    when(call.method) {
                        "copyPairing" -> {
                            val value=call.argument<String>("value") ?: error("missing")
                            require(Regex("[A-Za-z0-9_-]{43}").matches(value))
                            val clipboard=getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                            val clip=ClipData.newPlainText("FBMN pairing",value)
                            if(Build.VERSION.SDK_INT>=24)clip.description.extras=PersistableBundle().apply {
                                putBoolean("android.content.extra.IS_SENSITIVE",true)
                            }
                            clipboard.setPrimaryClip(clip)
                            // Clear only our own unchanged clip; never erase unrelated clipboard data.
                            Handler(Looper.getMainLooper()).postDelayed({
                                try {
                                    val current=clipboard.primaryClip
                                    if(current?.description?.label=="FBMN pairing" && current.getItemAt(0).text?.toString()==value){
                                        if(Build.VERSION.SDK_INT>=28)clipboard.clearPrimaryClip()
                                        else clipboard.setPrimaryClip(ClipData.newPlainText("",""))
                                    }
                                }catch(_:Exception){}
                            },60000)
                            result.success(null)
                        }
                        "open" -> {
                            val raw = call.argument<String>("url") ?: error("missing")
                            require(validHttps(raw))
                            startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(raw)))
                            result.success(null)
                        }
                        "qr","shareQr" -> {
                            val raw = call.argument<String>("link") ?: error("missing")
                            require(validInvite(raw))
                            val png = qr(raw)
                            if(call.method == "qr") result.success(png) else {
                                val dir = File(cacheDir,"fbmn_qr").apply { mkdirs() }
                                // Avoid replacing a file while another app has an outstanding URI.
                                dir.listFiles()?.filter { it.name.endsWith(".png") && System.currentTimeMillis()-it.lastModified()>86400000L }?.forEach { it.delete() }
                                val file = File(dir,UUID.randomUUID().toString()+".png").apply { writeBytes(png) }
                                val uri = FileProvider.getUriForFile(this,packageName+".qr",file)
                                val intent = Intent(Intent.ACTION_SEND).apply {
                                    type = "image/png"
                                    putExtra(Intent.EXTRA_STREAM,uri)
                                    putExtra(Intent.EXTRA_TEXT,raw)
                                    clipData = ClipData.newRawUri("FBMN QR",uri)
                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                }
                                startActivity(Intent.createChooser(intent,"Chia sẻ mã định tuyến"))
                                result.success(null)
                            }
                        }
                        else -> result.notImplemented()
                    }
                } catch (_:Exception) { result.error("invalid_or_unavailable","Không thực hiện được thao tác.",null) }
            }
        }
    }
    private fun validHttps(raw:String):Boolean {
        val uri = try { java.net.URI(raw) } catch (_:Exception) { return false }
        val host=uri.host ?: return false
        return raw.length<=500 && uri.scheme=="https" && uri.rawAuthority==host &&
            uri.rawUserInfo==null && uri.rawQuery==null && uri.rawFragment==null &&
            Regex("[a-z0-9-]+(\\.[a-z0-9-]+)+").matches(host) &&
            host.substringAfterLast('.').first().isLetter() &&
            !host.contains("tando",true) && !host.contains("tan-do",true) &&
            !host.endsWith(".local") && !host.endsWith(".internal") && !host.endsWith(".localhost")
    }
    private fun validInvite(raw:String):Boolean {
        if(!validHttps(raw)) return false
        return Regex("/npp/[A-Z0-9][A-Z0-9_-]{2,47}").matches(java.net.URI(raw).rawPath)
    }
    private fun qr(link:String):ByteArray {
        val matrix=QRCodeWriter().encode(link,BarcodeFormat.QR_CODE,512,512,mapOf(EncodeHintType.MARGIN to 4))
        val pixels=IntArray(matrix.width*matrix.height) { i -> if(matrix.get(i%matrix.width,i/matrix.width)) Color.BLACK else Color.WHITE }
        val bitmap=Bitmap.createBitmap(pixels,matrix.width,matrix.height,Bitmap.Config.ARGB_8888)
        return ByteArrayOutputStream().use { stream ->
            check(bitmap.compress(Bitmap.CompressFormat.PNG,100,stream))
            bitmap.recycle()
            stream.toByteArray()
        }
    }
    override fun cleanUpFlutterEngine(flutterEngine:FlutterEngine) {
        updater?.unbind()
        utilities?.setMethodCallHandler(null)
        super.cleanUpFlutterEngine(flutterEngine)
    }
}
