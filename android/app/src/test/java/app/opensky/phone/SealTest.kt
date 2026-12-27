package app.opensky.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** The values come from app/phone/seal.js. Both sides have to agree on them. */
class SealTest {
    private val key = ByteArray(32) { 7 }
    private val room = "XRWlLQtnPZYdyYTLD58FXQ"

    private fun written() =
        JSONObject()
            .put("room", room)
            .put("from", "c")
            .put("kind", "s")
            .put("n", "FX0vrVsqDkap0z9e")
            .put("b", "RBS5EBiaVkGY_vzWo0Ny42tv70h4ucTnho9JzPR-_aCgxrL9QNa8oIYSA2tiRmKVR1lxZAaN64gsqgGmSSxZEA")

    @Test
    fun `the same key gives the same names and numbers`() {
        assertEquals(room, Seal.room(key))
        assertEquals("7064", Seal.digits(key))
        assertEquals("jwZmIWJbstPECYEzWz8uSofqQkQVsNGRla1JLdImc_4", Seal.text(Seal.derive(key, ByteArray(32) { 1 }, "session")))
    }

    @Test
    fun `what the computer sealed opens here, and only as what it was`() {
        val body = Seal.unseal(key, room, written())
        assertEquals("Jürgen’s PC", body.getJSONObject("m").getString("name"))
        assertThrows(Exception::class.java) { Seal.unseal(key, room, written().put("kind", "d")) }
        assertThrows(Exception::class.java) { Seal.unseal(ByteArray(32), room, written()) }
    }

    @Test
    fun `only a code from Opensky is read`() {
        assertNull(Code.read("https://example.com"))
        assertNull(Code.read("OPENSKY1:abc"))
        assertNull(Code.read(null))
    }
}
