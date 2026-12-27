package app.opensky.phone

import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

/** Runs everything on one thread. On the phone that's the main one. */
interface Clock {
    fun post(run: () -> Unit)

    /** Returns what cancels it. */
    fun later(ms: Long, run: () -> Unit): () -> Unit
}

/** One way to the computer: directly on this network, or through a relay. */
interface Way {
    val near: Boolean

    fun send(envelope: JSONObject)
}

/**
 * Finds the computer for one room. The local network goes first. A relay on the
 * internet is only asked if that doesn't answer soon.
 */
class Ways(
    private val room: String,
    private val hosts: List<String>,
    private val port: Int,
    private val relays: List<String>,
    private val clock: Clock,
    private val opened: (Way) -> Unit,
    private val lost: (Way) -> Unit = {},
    private val receive: (JSONObject, Way) -> Unit,
) {
    private val ways = mutableListOf<Socket>()
    private var closed = false
    private var wait: (() -> Unit)? = null

    fun start() {
        for (host in hosts) if (port > 0) ways += Near("ws://$host:$port/").also { it.start() }
        if (ways.isEmpty()) far() else soon()
    }

    private fun soon() {
        wait?.invoke()
        wait = clock.later(2500) { if (ways.none { it.near && it.up }) far() }
    }

    /** One way on this network is enough. The others rest until it's gone. */
    fun settle(on: Way) {
        for (way in ways) if (way.near && way !== on) way.close()
    }

    /** Also useful when the computer is on this network but doesn't answer. */
    fun far() {
        if (closed || ways.any { !it.near }) return
        for (relay in relays) ways += Relay(relay).also { it.start() }
    }

    fun close() {
        closed = true
        wait?.invoke()
        ways.forEach { it.close() }
    }

    private abstract inner class Socket(private val address: String) : WebSocketListener(), Way {
        protected var socket: WebSocket? = null
        private var tries = 0
        private var again: (() -> Unit)? = null
        val resting get() = socket == null && again == null
        var up = false
            private set

        fun start() {
            again = null
            if (closed) return
            val request = Request.Builder().url(address)
            if (!near) request.header("Sec-WebSocket-Protocol", "mqtt")
            socket = client.newWebSocket(request.build(), this)
        }

        fun close() {
            again?.invoke()
            again = null
            socket?.cancel()
            socket = null
            up = false
        }

        protected fun ready() {
            tries = 0
            up = true
            opened(this)
        }

        protected fun take(text: String) {
            val envelope = runCatching { JSONObject(text) }.getOrNull() ?: return
            if (envelope.optString("room") != room || envelope.optString("from") != "c") return
            runCatching { receive(envelope, this) }
        }

        protected fun on(from: WebSocket, run: () -> Unit) =
            clock.post { if (!closed && from === socket) run() }

        private fun over(from: WebSocket) =
            on(from) {
                socket = null
                val was = up
                up = false
                gone()
                val ms = minOf(30000L, 1500L shl minOf(tries++, 5))
                again = clock.later(ms) { start() }
                if (near && was) {
                    ways.filter { it.near && it.resting }.forEach { it.start() }
                    soon()
                }
                lost(this)
            }

        protected open fun gone() {}

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = over(webSocket)

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = over(webSocket)

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.cancel()
        }
    }

    private inner class Near(address: String) : Socket(address) {
        override val near = true

        override fun onOpen(webSocket: WebSocket, response: Response) = on(webSocket) { ready() }

        override fun onMessage(webSocket: WebSocket, text: String) = on(webSocket) { take(text) }

        override fun send(envelope: JSONObject) {
            socket?.send(envelope.toString())
        }
    }

    /** The few parts of MQTT 3.1.1 that this needs. */
    private inner class Relay(address: String) : Socket(address) {
        override val near = false
        private var left = ByteArray(0)
        private var joined = false

        override fun onOpen(webSocket: WebSocket, response: Response) =
            on(webSocket) {
                left = ByteArray(0)
                webSocket.send(Mqtt.connect("p" + Seal.text(Seal.random(9))))
                beat(webSocket)
            }

        private fun beat(from: WebSocket) {
            clock.later(25000) {
                if (from === socket && !closed) {
                    from.send(Mqtt.ping())
                    beat(from)
                }
            }
        }

        override fun gone() {
            joined = false
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) =
            on(webSocket) {
                left += bytes.toByteArray()
                while (true) {
                    val packet = runCatching { Mqtt.take(left) }.getOrElse { return@on webSocket.cancel() } ?: break
                    left = packet.rest
                    when (packet.type shr 4) {
                        2 -> webSocket.send(Mqtt.subscribe("opensky/v1/$room/p"))
                        9 -> {
                            joined = true
                            ready()
                        }
                        3 -> take(Mqtt.message(packet))
                    }
                }
            }

        override fun send(envelope: JSONObject) {
            if (joined) socket?.send(Mqtt.publish("opensky/v1/$room/c", envelope.toString()))
        }
    }

    companion object {
        private val client =
            OkHttpClient.Builder()
                .connectTimeout(5, TimeUnit.SECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
                .followRedirects(false)
                .build()
    }
}

object Mqtt {
    class Packet(val type: Int, val body: ByteArray, val rest: ByteArray)

    private fun packet(type: Int, body: ByteArray): ByteString {
        val out = ByteArrayOutputStream()
        out.write(type)
        var left = body.size
        do {
            out.write((left % 128) or (if (left > 127) 128 else 0))
            left /= 128
        } while (left > 0)
        out.write(body)
        return out.toByteArray().toByteString()
    }

    private fun string(text: String): ByteArray {
        val data = text.toByteArray()
        return byteArrayOf((data.size shr 8).toByte(), data.size.toByte()) + data
    }

    fun connect(id: String) = packet(0x10, string("MQTT") + byteArrayOf(4, 2, 0, 60) + string(id))

    fun subscribe(topic: String) = packet(0x82, byteArrayOf(0, 1) + string(topic) + 0)

    fun publish(topic: String, data: String) = packet(0x30, string(topic) + data.toByteArray())

    fun ping() = packet(0xC0, ByteArray(0))

    fun take(data: ByteArray): Packet? {
        var length = 0
        for (i in 1..4) {
            if (data.size <= i) return null
            val byte = data[i].toInt() and 255
            length += (byte and 127) shl (7 * (i - 1))
            if (byte and 128 != 0) continue
            require(length <= 262144) { "Too long." }
            val end = i + 1 + length
            if (data.size < end) return null
            return Packet(data[0].toInt() and 255, data.copyOfRange(i + 1, end), data.copyOfRange(end, data.size))
        }
        error("Unreadable packet.")
    }

    fun message(packet: Packet): String {
        val body = packet.body
        val name = ((body[0].toInt() and 255) shl 8) or (body[1].toInt() and 255)
        val from = 2 + name + (if (packet.type and 6 != 0) 2 else 0)
        return String(body, from, body.size - from)
    }
}
