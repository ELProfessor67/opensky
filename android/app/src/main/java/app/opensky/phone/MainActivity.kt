package app.opensky.phone

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import com.google.zxing.BarcodeFormat
import com.journeyapps.barcodescanner.BarcodeView
import com.journeyapps.barcodescanner.DefaultDecoderFactory
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer

object Phone {
    fun hears(context: Context) = allowed(context, Manifest.permission.RECORD_AUDIO)

    fun sees(context: Context) = allowed(context, Manifest.permission.CAMERA)

    private fun allowed(context: Context, name: String) =
        context.checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED
}

/** One window that draws whatever Remote knows. */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private lateinit var look: Look
    private var camera: BarcodeView? = null
    private var renderer: SurfaceViewRenderer? = null
    private var shown = ""
    private var scanning = false
    private var wrongCode = false
    private var refusedCamera = false
    private var refusedMic = false
    private var question: String? = null
    private var read = false

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        Remote.open(this)
        look = Look(this)
        root = FrameLayout(this)
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
        setContentView(root)
        scanning = Remote.computers.isEmpty()
    }

    override fun onStart() {
        super.onStart()
        Remote.changed = ::draw
        Remote.askMicrophone = ::askForMicrophone
        Remote.inView(true)
        shown = ""
        draw()
    }

    override fun onResume() {
        super.onResume()
        camera?.resume()
    }

    override fun onPause() {
        camera?.pause()
        super.onPause()
    }

    override fun onStop() {
        dropViews()
        Remote.changed = {}
        Remote.askMicrophone = null
        Remote.inView(false)
        super.onStop()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            Remote.step == Remote.Step.CONNECTED && Remote.wantsScreen -> Remote.screen(false)
            Remote.step == Remote.Step.CONNECTED || Remote.step == Remote.Step.CONNECTING -> moveTaskToBack(true)
            Remote.step == Remote.Step.LOST -> Remote.leaveLost()
            Remote.pairing != null || Remote.refused -> Remote.cancelPairing()
            scanning && Remote.computers.isNotEmpty() -> {
                scanning = false
                draw()
            }
            else -> {
                @Suppress("DEPRECATION")
                super.onBackPressed()
            }
        }
    }

    // ---- permissions ----

    private fun askForMicrophone() {
        val names = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) names += Manifest.permission.POST_NOTIFICATIONS
        requestPermissions(names.toTypedArray(), MIC)
    }

    override fun onRequestPermissionsResult(code: Int, names: Array<String>, results: IntArray) {
        if (code == CAMERA) refusedCamera = !Phone.sees(this)
        if (code == MIC) {
            refusedMic = !Phone.hears(this)
            Remote.microphoneAnswered(!refusedMic)
        }
        shown = ""
        draw()
    }

    private fun openAppSettings() =
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

    // ---- drawing ----

    private fun draw() {
        if (isDestroyed) return
        val name =
            when {
                Remote.question != null -> "ask:" + Remote.question?.id
                Remote.step == Remote.Step.CONNECTED && Remote.wantsScreen -> "screen:" + (Remote.picture != null)
                Remote.step == Remote.Step.CONNECTED -> "talk"
                Remote.step == Remote.Step.CONNECTING -> "connecting"
                Remote.step == Remote.Step.LOST -> "lost"
                refusedMic && !Phone.hears(this) -> "mic"
                Remote.pairing != null -> "wait"
                Remote.refused -> "refused"
                scanning -> "scan"
                else -> "list"
            }
        // The camera and the live picture stay in place while words change.
        if (name == shown && name == "scan" && !wrongCode) return
        if (name != shown || !name.startsWith("screen:true")) {
            if (name != shown) dropViews()
            root.removeAllViews()
        }
        val wide = name.startsWith("screen")
        requestedOrientation =
            if (wide) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        fullScreen(wide)
        val same = name == shown
        shown = name
        when (name.substringBefore(":")) {
            "ask" -> drawQuestion(Remote.question!!)
            "screen" -> if (!same || Remote.picture == null) drawScreen() else screenKeys()
            "talk" -> drawTalk()
            "connecting" ->
                message(getString(R.string.connecting, Remote.name), "", look.quietButton(R.string.cancel) { Remote.hangUp() })
            "lost" ->
                message(
                    getString(R.string.lost_title),
                    getString(R.string.lost_detail),
                    look.quietButton(R.string.back) { Remote.leaveLost() },
                    look.mainButton(R.string.again) { Remote.again() },
                )
            "mic" ->
                message(
                    getString(R.string.mic_off),
                    getString(R.string.mic_detail),
                    look.quietButton(R.string.back) {
                        refusedMic = false
                        draw()
                    },
                    look.mainButton(R.string.turn_on) { openAppSettings() },
                )
            "wait" -> drawWait()
            "refused" ->
                message(
                    getString(R.string.refused),
                    getString(R.string.refused_detail),
                    look.mainButton(R.string.scan_code) {
                        scanning = true
                        Remote.cancelPairing()
                    },
                )
            "scan" -> drawScan()
            else -> drawList()
        }
    }

    private fun column() = look.column().also { root.addView(it, FrameLayout.LayoutParams(-1, -1)) }

    private fun message(title: String, detail: String, vararg buttons: View) {
        val page = column()
        page.addView(look.space())
        page.addView(look.title(title))
        if (detail.isNotEmpty()) page.addView(look.words(detail))
        page.addView(look.space())
        page.addView(look.row(*buttons))
    }

    private fun drawList() {
        val page = column()
        page.addView(look.title(getString(R.string.computers)))
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        for ((computer, there) in Remote.computers) {
            val item = look.item(computer.name, getString(if (there) R.string.ready else R.string.not_found), there)
            item.setOnClickListener { if (there) Remote.connect(computer.id) }
            item.setOnLongClickListener {
                askToRemove(computer)
                true
            }
            item.addView(
                look.icon(R.drawable.ic_close, 40).apply {
                    contentDescription = getString(R.string.remove, computer.name)
                    setOnClickListener { askToRemove(computer) }
                },
            )
            list.addView(item)
        }
        page.addView(ScrollView(this).apply { addView(list) }, LinearLayout.LayoutParams(-1, 0, 1f))
        page.addView(
            look.row(
                look.mainButton(R.string.scan_code) {
                    scanning = true
                    draw()
                },
            ),
        )
    }

    private fun askToRemove(computer: Computer) {
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.remove, computer.name))
            .setMessage(R.string.remove_detail)
            .setNegativeButton(R.string.keep, null)
            .setPositiveButton(R.string.remove_yes) { _, _ ->
                Remote.forget(computer.id)
                scanning = Remote.computers.isEmpty()
                draw()
            }
            .show()
    }

    private fun drawScan() {
        if (!Phone.sees(this)) {
            if (!refusedCamera) requestPermissions(arrayOf(Manifest.permission.CAMERA), CAMERA)
            return message(
                getString(R.string.camera_off),
                getString(R.string.camera_detail),
                look.mainButton(R.string.turn_on) { openAppSettings() },
            )
        }
        val page = column()
        page.addView(look.title(getString(R.string.scan_title)))
        page.addView(look.words(getString(if (wrongCode) R.string.scan_wrong else R.string.scan_detail)))
        wrongCode = false
        dropCamera()
        val view = BarcodeView(this)
        view.decoderFactory = DefaultDecoderFactory(listOf(BarcodeFormat.QR_CODE))
        view.decodeSingle { result ->
            val code = Code.read(result.text)
            if (code != null) {
                scanning = false
                Remote.scanned(code)
            } else {
                wrongCode = true
                draw()
            }
        }
        camera = view
        val frame = FrameLayout(this).apply { addView(view, FrameLayout.LayoutParams(-1, -1)) }
        look.rounded(frame, 20)
        page.addView(frame, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = look.dp(20) })
        page.addView(look.words(getString(R.string.scan_note), 13f))
        view.resume()
    }

    private fun drawWait() {
        val page = column()
        page.addView(look.space())
        page.addView(look.title(getString(R.string.wait_title)))
        page.addView(look.words(getString(R.string.wait_detail)))
        page.addView(look.title(Remote.pairing?.digits ?: "", 48f).apply { setPadding(0, look.dp(24), 0, 0) })
        page.addView(look.space())
        page.addView(look.row(look.quietButton(R.string.cancel) { Remote.cancelPairing() }))
    }

    private fun head(page: LinearLayout) {
        val where = Remote.near?.let { getString(if (it) R.string.near else R.string.far) } ?: ""
        page.addView(
            look.head(Remote.name, where, look.linkButton(getString(R.string.disconnect)) { Remote.hangUp() }),
        )
    }

    private fun drawTalk() {
        val page = column()
        head(page)
        page.addView(look.space())
        val muted = Remote.muted
        val on = !muted && Remote.listening
        page.addView(
            look.orb(on, if (muted) R.drawable.ic_mic_off else R.drawable.ic_mic).apply {
                contentDescription = getString(if (muted) R.string.unmute else if (on) R.string.listening else R.string.tap_to_talk)
                setOnClickListener { if (muted) Remote.mute() else if (!Remote.listening) Remote.listen() }
            },
        )
        val first =
            when {
                Remote.said.isNotEmpty() -> Remote.said
                muted -> getString(R.string.muted)
                on -> getString(R.string.listening)
                else -> getString(R.string.tap_to_talk)
            }
        val second = if (muted) getString(R.string.muted_detail) else Remote.reply
        page.addView(look.middle(first, 17f, true).apply { setPadding(0, look.dp(36), 0, 0) })
        val text = ScrollView(this).apply { addView(look.middle(second, 15f, false)) }
        page.addView(text, LinearLayout.LayoutParams(-1, 0, 1.6f))
        if (Remote.carry.isNotEmpty())
            page.addView(look.row(look.mainButton(Remote.carry) { Remote.carryOn() }).apply { setPadding(0, 0, 0, look.dp(20)) })
        page.addView(
            look.keys(
                look.key(
                    if (muted) R.drawable.ic_mic_off else R.drawable.ic_mic,
                    getString(if (muted) R.string.unmute else R.string.mute),
                    muted,
                ) { Remote.mute() },
                look.key(
                    if (Remote.quiet) R.drawable.ic_speaker_off else R.drawable.ic_speaker,
                    getString(if (Remote.quiet) R.string.voice_off else R.string.voice_on),
                    Remote.quiet,
                ) { Remote.hush() },
                look.key(R.drawable.ic_screen, getString(R.string.screen), false) {
                    if (Remote.mayWatch) Remote.screen(true)
                    else AlertDialog.Builder(this).setMessage(R.string.no_watching).setPositiveButton(R.string.close, null).show()
                },
                look.key(R.drawable.ic_stop, getString(R.string.stop), true) { Remote.stop() },
            ),
        )
    }

    private var screenKeys: () -> Unit = {}

    private fun drawScreen() {
        val track = Remote.picture
        val page = FrameLayout(this)
        page.setBackgroundColor(android.graphics.Color.BLACK)
        root.addView(page, FrameLayout.LayoutParams(-1, -1))
        if (track != null) {
            val view = SurfaceViewRenderer(this)
            view.init(Call.egl.eglBaseContext, null)
            view.setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT)
            view.setEnableHardwareScaler(true)
            page.addView(view, FrameLayout.LayoutParams(-1, -1, Gravity.CENTER))
            track.addSink(view)
            renderer = view
            sink = track
            page.addView(
                look.live(getString(R.string.live)),
                FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.START).apply { setMargins(look.dp(14), look.dp(14), 0, 0) },
            )
        } else page.addView(look.middle(getString(R.string.opening_screen), 15f, false), FrameLayout.LayoutParams(-1, -2, Gravity.CENTER))
        val keys = look.floating()
        fun redraw() {
            keys.removeAllViews()
            if (Remote.carry.isNotEmpty())
                keys.addView(
                    look.mainButton(Remote.carry) { Remote.carryOn() }.apply { setPadding(look.dp(20), 0, look.dp(20), 0) },
                    LinearLayout.LayoutParams(-2, look.dp(54)).apply { setMargins(look.dp(5), 0, look.dp(5), 0) },
                )
            keys.addView(
                look.round(if (Remote.muted) R.drawable.ic_mic_off else R.drawable.ic_mic, getString(if (Remote.muted) R.string.unmute else R.string.mute), Remote.muted) {
                    Remote.mute()
                    redraw()
                },
            )
            keys.addView(
                look.round(if (Remote.quiet) R.drawable.ic_speaker_off else R.drawable.ic_speaker, getString(if (Remote.quiet) R.string.voice_off else R.string.voice_on), Remote.quiet) {
                    Remote.hush()
                    redraw()
                },
            )
            keys.addView(look.round(R.drawable.ic_close, getString(R.string.close), false) { Remote.screen(false) })
            keys.addView(look.round(R.drawable.ic_stop, getString(R.string.stop), true) { Remote.stop() })
        }
        redraw()
        screenKeys = ::redraw
        page.addView(
            keys,
            FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { bottomMargin = look.dp(14) },
        )
    }

    private var sink: org.webrtc.VideoTrack? = null

    private fun drawQuestion(ask: Remote.Question) {
        if (question != ask.id) {
            question = ask.id
            read = false
        }
        val page = column()
        head(page)
        val text = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        bitmap(ask.picture)?.let {
            text.addView(
                ImageView(this).apply {
                    setImageBitmap(it)
                    adjustViewBounds = true
                    maxHeight = look.dp(200)
                    setPadding(0, look.dp(16), 0, 0)
                },
            )
        }
        text.addView(look.title(ask.title).apply { setPadding(0, look.dp(20), 0, 0) })
        text.addView(look.words(ask.details))
        if (!ask.allow) text.addView(look.words(getString(R.string.on_computer)))
        val scroll = ScrollView(this).apply { addView(text) }
        page.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        val no = look.quietButton(ask.no) { Remote.answer(false) }
        if (!ask.allow) return page.addView(look.row(no))
        val yes = look.mainButton(ask.yes) { if (read) Remote.answer(true) }
        // Another app drawn over this one can't borrow the touch.
        yes.filterTouchesWhenObscured = true
        fun look() {
            read = read || !scroll.canScrollVertically(1)
            yes.isEnabled = read
            yes.alpha = if (read) 1f else 0.45f
            yes.text = if (read) ask.yes else getString(R.string.scroll_first)
        }
        scroll.setOnScrollChangeListener { _, _, _, _, _ -> look() }
        yes.isEnabled = false
        scroll.post { look() }
        page.addView(look.row(no, yes))
    }

    private fun bitmap(data: String?) =
        data?.let {
            runCatching {
                val bytes = Base64.decode(it.substringAfter(","), Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }.getOrNull()
        }

    private fun fullScreen(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= 30) {
            val bars = WindowInsets.Type.systemBars()
            if (on) window.insetsController?.hide(bars) else window.insetsController?.show(bars)
        }
    }

    private fun dropCamera() {
        camera?.stopDecoding()
        camera?.pause()
        camera = null
    }

    private fun dropViews() {
        dropCamera()
        renderer?.let { view ->
            runCatching { sink?.removeSink(view) }
            view.release()
        }
        renderer = null
        sink = null
    }

    companion object {
        private const val CAMERA = 1
        private const val MIC = 2
    }
}
