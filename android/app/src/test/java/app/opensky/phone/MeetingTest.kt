package app.opensky.phone

import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.BitMatrix
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** This phone's code against the computer's own, on one machine. */
class MeetingTest {
    private val thread = Executors.newSingleThreadScheduledExecutor()
    private val clock =
        object : Clock {
            override fun post(run: () -> Unit) {
                thread.execute(run)
            }

            override fun later(ms: Long, run: () -> Unit): () -> Unit {
                val task = thread.schedule(run, ms, TimeUnit.MILLISECONDS)
                return { task.cancel(false) }
            }
        }
    private var computer: Process? = null
    private val lines = LinkedBlockingQueue<String>()

    @After
    fun stop() {
        computer?.destroy()
        thread.shutdownNow()
    }

    private fun start(way: String) {
        val script = File("../../test/helpers/computer.js").canonicalPath
        val process = ProcessBuilder("node", script, way).redirectErrorStream(true).start()
        computer = process
        Thread { process.inputStream.bufferedReader().forEachLine(lines::put) }.apply { isDaemon = true }.start()
    }

    private fun next(word: String): String {
        while (true) {
            val line = lines.poll(10, TimeUnit.SECONDS) ?: error("The computer never said $word.")
            if (line.startsWith("$word ")) return line.substring(word.length + 1)
        }
    }

    private fun tell(line: String) =
        computer!!.outputStream.run {
            write((line + "\n").toByteArray())
            flush()
        }

    // The picture on the computer's screen, read by the app's own reader.
    private fun scan(rows: List<String>): String {
        val picture = BitMatrix((rows.size + 8) * 4)
        for ((y, row) in rows.withIndex())
            for ((x, bit) in row.withIndex()) if (bit == '1') picture.setRegion((x + 4) * 4, (y + 4) * 4, 4, 4)
        val pixels = IntArray(picture.width * picture.height) { if (picture.get(it % picture.width, it / picture.width)) 0 else 0xFFFFFF }
        val source = RGBLuminanceSource(picture.width, picture.height, pixels)
        return QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source))).text
    }

    private fun pair(way: String): Computer {
        start(way)
        val text = next("code")
        assertEquals(text, scan(next("rows").split(",")))
        val code = Code.read(text)!!
        assertEquals("Laptop", code.name)
        val done = LinkedBlockingQueue<Computer>()
        val waiting = LinkedBlockingQueue<String>()
        thread.submit {
            lateinit var pairing: Pairing
            pairing = Pairing(code, "Test phone", clock, { waiting.put(pairing.digits) }) { done.put(it!!) }
            pairing.start()
        }.get()
        // The computer lets it in only if both show the same number.
        tell("digits " + waiting.poll(10, TimeUnit.SECONDS))
        return done.poll(10, TimeUnit.SECONDS)!!
    }

    private fun meet(way: String) {
        val known = pair(way)
        val heard = LinkedBlockingQueue<JSONObject>()
        val there = LinkedBlockingQueue<Boolean>()
        val visit = Visit(known, clock, { there.put(it.there) }, { _, message -> heard.put(message) })
        thread.submit { visit.start() }.get()
        assertTrue(there.poll(10, TimeUnit.SECONDS)!!)
        thread.submit { visit.say(JSONObject().put("t", "call")) }.get()
        val offer = heard.poll(10, TimeUnit.SECONDS)!!
        assertEquals("computer’s", offer.getString("sdp"))
        thread.submit { visit.say(JSONObject().put("t", "answer").put("sdp", "phone’s")) }.get()
        assertEquals("phone’s", next("answer"))

        // What goes directly is sealed as well, in both directions.
        val hello = thread.submit<JSONObject?> { visit.open(next("data")) }.get()
        assertEquals("hello", hello!!.getString("t"))
        assertEquals("Test phone", next("connected"))
        tell("data " + thread.submit<String> { visit.seal(JSONObject().put("t", "listen")) }.get())
        assertEquals("listen", next("heard"))
        tell("ask Pay for this?")
        val ask = thread.submit<JSONObject?> { visit.open(next("data")) }.get()
        assertNotNull(ask)
        assertEquals("Pay for this?", ask!!.getString("title"))
        val no = JSONObject().put("t", "answer").put("id", ask.getString("id")).put("yes", false)
        tell("data " + thread.submit<String> { visit.seal(no) }.get())
        assertEquals("false", next("answered"))

        thread.submit { visit.say(JSONObject().put("t", "bye")) }.get()
        assertEquals("bye", next("ended"))
        thread.submit { visit.close() }.get()
    }

    @Test
    fun `it meets the computer on the same network`() = meet("near")

    @Test
    fun `it meets the computer through a relay from anywhere else`() = meet("far")

    @Test
    fun `it leaves the relay as soon as the same network works`() {
        val known = pair("late")
        val there = LinkedBlockingQueue<Boolean>()
        val heard = LinkedBlockingQueue<JSONObject>()
        val visit = Visit(known, clock, { there.put(it.there) }, { _, message -> heard.put(message) })
        thread.submit { visit.start() }.get()
        assertTrue(there.poll(10, TimeUnit.SECONDS)!!)
        assertEquals("far", next("way"))
        lines.clear()
        tell("lan ")
        while (next("way") != "near") Unit
        // The same visit goes on, and the offer comes the new way.
        lines.clear()
        thread.submit { visit.say(JSONObject().put("t", "call")) }.get()
        assertEquals("near", next("way"))
        assertEquals("offer", heard.poll(10, TimeUnit.SECONDS)!!.getString("t"))
        thread.submit { visit.close() }.get()
    }
}
