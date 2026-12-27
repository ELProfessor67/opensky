package app.opensky.phone

import org.json.JSONArray
import org.json.JSONObject

val usualRelays =
    listOf("wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt")

fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).map(::getString)

/** A computer that let this phone in. */
data class Computer(
    val id: String,
    val name: String,
    val key: ByteArray,
    val hosts: List<String>,
    val port: Int,
    val relays: List<String>,
) {
    /** Computers get another address with another network. */
    fun moved(message: JSONObject) =
        copy(
            hosts = message.optJSONArray("h").strings().ifEmpty { hosts },
            port = message.optInt("p", port),
            name = message.optString("name", name).ifBlank { name },
        )

    override fun equals(other: Any?) = other is Computer && other.id == id && other.name == name && other.hosts == hosts && other.port == port

    override fun hashCode() = id.hashCode()
}

/** What the code on the computer's screen says. */
class Code(
    val secret: ByteArray,
    val publicKey: ByteArray,
    val hosts: List<String>,
    val port: Int,
    val name: String,
    val relays: List<String>,
) {
    companion object {
        private const val START = "OPENSKY1:"

        fun read(text: String?): Code? =
            runCatching {
                require(text != null && text.startsWith(START))
                val body = JSONObject(String(Seal.bytes(text.substring(START.length))))
                Code(
                    Seal.bytes(body.getString("s"), 32),
                    Seal.bytes(body.getString("k"), 65),
                    body.optJSONArray("h").strings(),
                    body.optInt("p"),
                    body.optString("n", "Computer"),
                    body.optJSONArray("r")?.strings() ?: usualRelays,
                )
            }.getOrNull()
    }
}

/** From the scan until somebody at the computer clicks Allow. */
class Pairing(
    private val code: Code,
    private val phoneName: String,
    private val clock: Clock,
    private val waiting: () -> Unit,
    private val done: (Computer?) -> Unit,
) {
    private val exchange = Exchange()
    private val key = exchange.key(code.publicKey, code.secret)
    private val room = Seal.room(code.secret)
    val digits = Seal.digits(key)
    private var over = false
    private var answered = false
    private val ways =
        Ways(room, code.hosts, code.port, code.relays, clock, { if (!answered) ask(it) }) { envelope, _ -> take(envelope) }
    private val late = clock.later(130000) { finish(null) }

    fun start() = ways.start()

    private fun ask(way: Way) {
        val body = JSONObject().put("name", phoneName)
        way.send(Seal.seal(key, room, "pair", body).put("pub", Seal.text(exchange.publicKey)))
    }

    private fun take(envelope: JSONObject) {
        if (envelope.getString("kind") != "pair") return
        val body = Seal.unseal(key, room, envelope)
        when (body.getString("t")) {
            "wait" -> {
                answered = true
                waiting()
            }
            "refused" -> finish(null)
            "paired" ->
                finish(
                    Computer(
                        body.getString("id"),
                        body.optString("name", code.name),
                        Seal.bytes(body.getString("key"), 32),
                        body.optJSONArray("h").strings(),
                        body.optInt("p"),
                        body.optJSONArray("r").strings().ifEmpty { code.relays },
                    ),
                )
        }
    }

    private fun finish(computer: Computer?) {
        if (over) return
        over = true
        late()
        ways.close()
        done(computer)
    }

    fun cancel() {
        over = true
        late()
        ways.close()
    }
}

/** Keeps in touch with one computer while the app is open. */
class Visit(
    computer: Computer,
    private val clock: Clock,
    private val changed: (Visit) -> Unit,
    private val heard: (Visit, JSONObject) -> Unit,
) {
    var computer = computer
        private set

    var there = false
        private set

    /** The sound and picture have their own connection, without this one. */
    var calling = false

    private val room = Seal.room(computer.key)
    private val open = linkedSetOf<Way>()
    private var ways: Ways? = null
    private var way: Way? = null
    private var a = ByteArray(0)
    private var session: Session? = null
    private var timer: (() -> Unit)? = null
    private var tries = 0
    private var silent = 0
    private var closed = false

    fun start() {
        closed = false
        open.clear()
        ways =
            Ways(room, computer.hosts, computer.port, computer.relays, clock, ::opened, ::lost) { envelope, from -> take(envelope, from) }
                .also { it.start() }
    }

    private fun opened(from: Way) {
        open.remove(from)
        open.add(from)
        // This network is faster than a relay, and nobody outside takes part.
        if (session != null && (way == null || (from.near && way?.near == false))) {
            way = from
            if (from.near) ways?.settle(from)
            ping()
        } else if (session == null && timer == null) hello()
    }

    private fun lost(from: Way) {
        open.remove(from)
        if (way === from) way = open.firstOrNull()
    }

    // One way after the other. Two at once would begin two visits.
    private fun hello() {
        timer?.invoke()
        timer = null
        if (closed || open.isEmpty()) return
        val next = open.sortedByDescending { it.near }[tries++ % open.size]
        session = null
        a = Seal.random(16)
        next.send(Seal.seal(computer.key, room, "hello", JSONObject().put("a", Seal.text(a))))
        if (tries > 1) ways?.far()
        timer = clock.later(3000) { hello() }
    }

    private fun take(envelope: JSONObject, from: Way) {
        when (envelope.getString("kind")) {
            "hello" -> {
                // Somebody can repeat our “hello”. Only the first answer counts.
                if (session != null) return
                val body = Seal.unseal(computer.key, room, envelope)
                if (body.getString("a") != Seal.text(a)) return
                session = Session(computer.key, room, a, Seal.bytes(body.getString("b"), 16))
                way = from
                if (from.near) ways?.settle(from)
                silent = 0
                ping()
            }
            "s" -> {
                val message = (session ?: return).open(envelope)
                silent = 0
                tries = 0
                if (message.optString("t") == "pong") computer = computer.moved(message)
                if (!there || message.optString("t") == "pong") {
                    there = true
                    changed(this)
                }
                if (message.optString("t") != "pong") heard(this, message)
            }
        }
    }

    private fun ping() {
        timer?.invoke()
        if (closed) return
        // A call goes on by itself. Beginning another visit would end it.
        if (silent++ >= 2 && !calling) return again()
        say(JSONObject().put("t", "ping"))
        timer = clock.later(8000) { ping() }
    }

    private fun again() {
        timer?.invoke()
        timer = null
        session = null
        way = null
        there = false
        changed(this)
        hello()
    }

    fun say(message: JSONObject) {
        session?.let { way?.send(it.seal("s", message)) }
    }

    /** For what goes directly to the computer. */
    fun seal(message: JSONObject): String? = session?.seal("d", message)?.toString()

    fun open(text: String): JSONObject? = runCatching { session?.open(JSONObject(text)) }.getOrNull()

    fun close() {
        closed = true
        timer?.invoke()
        timer = null
        ways?.close()
        ways = null
        session = null
        there = false
    }
}
