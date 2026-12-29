package app.opensky.phone

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import org.json.JSONObject
import org.webrtc.VideoTrack

/** Everything the app knows right now. The window only draws it. */
object Remote {
    class Question(
        val id: String,
        val title: String,
        val details: String,
        val no: String,
        val yes: String,
        val allow: Boolean,
        val picture: String?,
    )

    enum class Step { IDLE, CONNECTING, CONNECTED, LOST }

    val clock =
        object : Clock {
            private val main = Handler(Looper.getMainLooper())

            override fun post(run: () -> Unit) {
                main.post(run)
            }

            override fun later(ms: Long, run: () -> Unit): () -> Unit {
                val task = Runnable(run)
                main.postDelayed(task, ms)
                return { main.removeCallbacks(task) }
            }
        }

    private lateinit var app: Context
    private lateinit var store: Store
    private val visits = mutableListOf<Visit>()
    private var call: Call? = null
    private var visit: Visit? = null
    private var late: (() -> Unit)? = null
    private var inView = false

    var changed: () -> Unit = {}
    var askMicrophone: (() -> Unit)? = null
    var step = Step.IDLE
        private set

    var pairing: Pairing? = null
        private set

    var refused = false
        private set

    var question: Question? = null
        private set

    var picture: VideoTrack? = null
        private set

    var mode = "idle"
        private set

    var said = ""
        private set

    var reply = ""
        private set

    var listening = false
        private set

    /** The words on the computer's button that goes on with a paused request, or nothing. */
    var carry = ""
        private set

    var near: Boolean? = null
        private set

    var mayWatch = true
        private set

    var watching = false
        private set

    var wantsScreen = false
        private set

    val muted get() = call?.muted == true
    val quiet get() = call?.quiet == true
    val name get() = visit?.computer?.name ?: ""
    val computers get() = visits.map { it.computer to it.there }

    fun open(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        store = Store(app)
        store.read().forEach { visits += visit(it) }
    }

    private fun visit(computer: Computer) =
        Visit(
            computer,
            clock,
            { v ->
                val saved = store.read()
                if (v in visits && saved.any { it.id == v.computer.id && it != v.computer }) save()
                changed()
            },
            ::heard,
        )

    private fun save() = store.write(visits.map { it.computer })

    /** The computers see this phone only while the app is open. */
    fun inView(now: Boolean) {
        if (inView == now) return
        inView = now
        for (v in visits) if (v !== visit) if (now) v.start() else v.close()
        if (!now && step == Step.CONNECTED && wantsScreen) direct(JSONObject().put("t", "screen").put("on", false))
        if (now && step == Step.CONNECTED && wantsScreen) direct(JSONObject().put("t", "screen").put("on", true))
    }

    fun scanned(code: Code) {
        pairing?.cancel()
        refused = false
        val own = Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME)
        val name = own?.takeIf { it.isNotBlank() } ?: "${Build.MANUFACTURER} ${Build.MODEL}"
        pairing =
            Pairing(code, name, clock, { changed() }) { computer ->
                pairing = null
                refused = computer == null
                if (computer != null) {
                    val v = visit(computer)
                    visits += v
                    save()
                    if (inView) v.start()
                }
                changed()
                // Asked now, so the first connection doesn't have to wait for it.
                if (computer != null && !Phone.hears(app)) askMicrophone?.invoke()
            }.also { it.start() }
        changed()
    }

    fun cancelPairing() {
        pairing?.cancel()
        pairing = null
        refused = false
        changed()
    }

    fun forget(id: String) {
        val v = visits.firstOrNull { it.computer.id == id } ?: return
        if (v === visit) end(Step.IDLE)
        v.close()
        visits -= v
        save()
        changed()
    }

    fun connect(id: String) {
        val v = visits.firstOrNull { it.computer.id == id } ?: return
        if (!v.there) return
        begin(v)
        v.say(JSONObject().put("t", "call"))
        changed()
    }

    private var last: String? = null

    fun again() {
        val v = visits.firstOrNull { it.computer.id == last }
        step = Step.IDLE
        if (v?.there == true) connect(v.computer.id) else changed()
    }

    fun leaveLost() {
        step = Step.IDLE
        changed()
    }

    private fun begin(v: Visit) {
        end(Step.IDLE)
        visit = v
        last = v.computer.id
        step = Step.CONNECTING
        late = clock.later(32000) { if (step == Step.CONNECTING) end(Step.LOST) }
    }

    private fun heard(v: Visit, message: JSONObject) {
        when (message.optString("t")) {
            "offer" -> {
                val number = message.optInt("call")
                if (number != 0 && number == ended) return
                if (visit === v && number != 0 && number == offered) {
                    call?.answer?.let(v::say)
                    return
                }
                if (visit !== v || offered != 0) begin(v)
                offered = number
                val start = { if (visit === v) answer(v, message) }
                if (Phone.hears(app)) start() else {
                    waiting = start
                    askMicrophone?.invoke()
                }
                changed()
            }
            "ice" -> if (visit === v) call?.ice(message) ?: run { early += message }
            "bye" -> if (visit === v) end(if (step == Step.CONNECTING) Step.LOST else Step.IDLE)
            "removed" -> forget(v.computer.id)
        }
    }

    // The computer sends its offer again until the answer comes.
    private var offered = 0
    private var ended = 0

    private fun failed(v: Visit, why: String) {
        Log.w("Opensky", "Couldn't connect: $why")
        v.say(JSONObject().put("t", "failed").put("why", why))
        if (visit === v) end(Step.LOST)
    }

    private var waiting: (() -> Unit)? = null
    private val early = mutableListOf<JSONObject>()

    fun microphoneAnswered(allowed: Boolean) {
        val start = waiting
        waiting = null
        if (allowed) start?.invoke() else if (start != null) hangUp()
    }

    private fun answer(v: Visit, offer: JSONObject) {
        if (call != null) return
        // Android lets an app hear in the background only with this in place.
        runCatching { app.startForegroundService(Intent(app, CallService::class.java)) }
        v.calling = true
        try {
            call =
                Call(app, clock, v::say, { direct(v, it) }, {
                    picture = it
                    changed()
                }) { why ->
                    if (visit === v) {
                        if (why == null) up() else if (step == Step.CONNECTING) failed(v, why) else end(Step.LOST)
                    }
                }
            call?.offer(offer)
            early.forEach { call?.ice(it) }
            early.clear()
        } catch (error: Throwable) {
            // Without this, nobody would hear that it can't work.
            failed(v, "${error.javaClass.simpleName}: ${error.message}")
        }
    }

    private fun up() {
        late?.invoke()
        step = Step.CONNECTED
        clock.later(1500) { call?.nearby { near = it; changed() } }
        changed()
    }

    private fun direct(v: Visit, text: String) {
        val message = v.open(text) ?: return
        when (message.optString("t")) {
            "hello" -> mayWatch = message.optBoolean("watch", true)
            "state" -> {
                mode = message.optString("mode")
                said = message.optString("said")
                reply = message.optString("reply")
                listening = message.optBoolean("voice")
                carry = message.optString("carry")
            }
            "watching" -> {
                watching = message.optBoolean("on")
                if (!watching) wantsScreen = false
            }
            "ask" ->
                question =
                    Question(
                        message.getString("id"),
                        message.optString("title"),
                        message.optString("details"),
                        message.optString("no"),
                        message.optString("yes"),
                        message.optBoolean("allow"),
                        message.optString("picture").takeIf { it.startsWith("data:image/") },
                    )
            "asked" -> if (question?.id == message.optString("id")) question = null
        }
        changed()
    }

    private fun direct(message: JSONObject) {
        visit?.seal(message)?.let { call?.send(it) }
    }

    fun answer(yes: Boolean) {
        val id = question?.id ?: return
        direct(JSONObject().put("t", "answer").put("id", id).put("yes", yes))
        changed()
    }

    fun mute() {
        call?.let { it.muted = !it.muted }
        changed()
    }

    fun hush() {
        call?.let { it.quiet = !it.quiet }
        changed()
    }

    fun stop() = direct(JSONObject().put("t", "stop"))

    /** The computer presses its own button, if it still shows one. */
    fun carryOn() {
        carry = ""
        direct(JSONObject().put("t", "carry"))
        changed()
    }

    fun listen() {
        call?.muted = false
        direct(JSONObject().put("t", "listen"))
        changed()
    }

    fun screen(on: Boolean) {
        wantsScreen = on
        direct(JSONObject().put("t", "screen").put("on", on))
        changed()
    }

    fun hangUp() {
        visit?.say(JSONObject().put("t", "bye"))
        end(Step.IDLE)
    }

    private fun end(next: Step) {
        late?.invoke()
        late = null
        if (offered != 0) ended = offered
        offered = 0
        waiting = null
        early.clear()
        question = null
        picture = null
        wantsScreen = false
        watching = false
        near = null
        mode = "idle"
        said = ""
        reply = ""
        listening = false
        carry = ""
        changed()
        call?.close()
        call = null
        val v = visit
        visit = null
        v?.calling = false
        if (!inView) v?.close()
        if (::app.isInitialized) app.stopService(Intent(app, CallService::class.java))
        step = next
        changed()
    }
}
