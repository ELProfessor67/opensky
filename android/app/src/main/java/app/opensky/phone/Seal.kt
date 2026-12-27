package app.opensky.phone

import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/**
 * The same steps as app/phone/seal.js on the computer. Everything between the
 * two is sealed here, so a relay can carry it without being able to read it.
 */
object Seal {
    private val chance = SecureRandom()

    fun random(length: Int) = ByteArray(length).also(chance::nextBytes)

    fun text(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun bytes(text: String, length: Int = 0): ByteArray {
        val out = Base64.getUrlDecoder().decode(text)
        require(length == 0 || out.size == length) { "Unreadable message." }
        return out
    }

    fun mac(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(key, "HmacSHA256"))
            doFinal(data)
        }

    /** HKDF for the 32 bytes that a key has. */
    fun derive(secret: ByteArray, salt: ByteArray, use: String): ByteArray =
        mac(mac(salt, secret), "opensky $use".toByteArray() + 1)

    fun room(key: ByteArray) = text(mac(key, "room".toByteArray()).copyOf(16))

    /** Four digits that are the same on both screens. */
    fun digits(key: ByteArray): String {
        val start = mac(key, "code".toByteArray()).copyOf(4)
        return "%04d".format(java.util.Locale.ROOT, BigInteger(1, start).mod(BigInteger.valueOf(10000)).toInt())
    }

    private fun about(room: String, from: String, kind: String) =
        "opensky1|$room|$from|$kind".toByteArray()

    fun seal(key: ByteArray, room: String, kind: String, body: JSONObject): JSONObject {
        val nonce = random(12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(about(room, "p", kind))
        return JSONObject()
            .put("v", 1)
            .put("room", room)
            .put("from", "p")
            .put("kind", kind)
            .put("n", text(nonce))
            .put("b", text(cipher.doFinal(body.toString().toByteArray())))
    }

    fun unseal(key: ByteArray, room: String, envelope: JSONObject): JSONObject {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val nonce = bytes(envelope.getString("n"), 12)
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(about(room, "c", envelope.getString("kind")))
        return JSONObject(String(cipher.doFinal(bytes(envelope.getString("b")))))
    }
}

/** This phone's half of the key exchange that begins with the code. */
class Exchange {
    private val pair =
        KeyPairGenerator.getInstance("EC").run {
            initialize(ECGenParameterSpec("secp256r1"))
            generateKeyPair()
        }

    val publicKey: ByteArray
        get() {
            val point = (pair.public as ECPublicKey).w
            return byteArrayOf(4) + fixed(point.affineX) + fixed(point.affineY)
        }

    fun key(theirs: ByteArray, secret: ByteArray): ByteArray {
        require(theirs.size == 65 && theirs[0] == 4.toByte()) { "Unreadable code." }
        val curve =
            AlgorithmParameters.getInstance("EC").run {
                init(ECGenParameterSpec("secp256r1"))
                getParameterSpec(ECParameterSpec::class.java)
            }
        val point =
            ECPoint(
                BigInteger(1, theirs.copyOfRange(1, 33)),
                BigInteger(1, theirs.copyOfRange(33, 65)),
            )
        val public = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, curve))
        val shared =
            KeyAgreement.getInstance("ECDH").run {
                init(pair.private)
                doPhase(public, true)
                generateSecret()
            }
        return Seal.derive(shared + secret, ByteArray(32), "pair")
    }

    private fun fixed(value: BigInteger): ByteArray {
        val bytes = value.toByteArray()
        val out = ByteArray(32)
        val from = maxOf(0, bytes.size - 32)
        bytes.copyInto(out, 32 - (bytes.size - from), from)
        return out
    }
}

/** One visit. Every message has its number, so nobody can repeat one. */
class Session(key: ByteArray, private val room: String, a: ByteArray, b: ByteArray) {
    private val key = Seal.derive(key, a + b, "session")
    private val sent = mutableMapOf("s" to 0L, "d" to 0L)
    private val seen = mapOf("s" to Seen(), "d" to Seen())

    fun seal(kind: String, message: JSONObject): JSONObject {
        val i = sent.getValue(kind) + 1
        sent[kind] = i
        return Seal.seal(key, room, kind, JSONObject().put("i", i).put("m", message))
    }

    fun open(envelope: JSONObject): JSONObject {
        val kind = envelope.getString("kind")
        val body = Seal.unseal(key, room, envelope)
        val message = body.getJSONObject("m")
        require(seen.getValue(kind).first(body.getLong("i"))) { "An old message." }
        return message
    }
}

/** A message can overtake an earlier one when the way changes. Each counts once. */
private class Seen {
    private var top = 0L
    private val recent = mutableSetOf<Long>()

    fun first(i: Long): Boolean {
        if (i < 1 || i <= top - 64 || !recent.add(i)) return false
        top = maxOf(top, i)
        recent.removeAll { it <= top - 64 }
        return true
    }
}
