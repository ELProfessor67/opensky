package app.opensky.phone

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

/** The computers this phone knows. Their keys are locked by the phone itself. */
class Store(context: Context) {
    private val file = context.getSharedPreferences("computers", Context.MODE_PRIVATE)

    fun read(): List<Computer> =
        runCatching {
            val list = JSONArray(file.getString("list", "[]"))
            (0 until list.length()).mapNotNull { i ->
                val c = list.getJSONObject(i)
                runCatching {
                    Computer(
                        c.getString("id"),
                        c.getString("name"),
                        unlock(c.getString("key")),
                        c.getJSONArray("hosts").strings(),
                        c.getInt("port"),
                        c.getJSONArray("relays").strings(),
                    )
                }.getOrNull()
            }
        }.getOrDefault(emptyList())

    fun write(list: List<Computer>) {
        val all = JSONArray()
        for (c in list)
            all.put(
                JSONObject()
                    .put("id", c.id)
                    .put("name", c.name)
                    .put("key", lock(c.key))
                    .put("hosts", JSONArray(c.hosts))
                    .put("port", c.port)
                    .put("relays", JSONArray(c.relays)),
            )
        file.edit().putString("list", all.toString()).apply()
    }

    private fun own(): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keys.getKey("opensky", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder("opensky", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }

    private fun lock(data: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, own()) }
        return Seal.text(cipher.iv + cipher.doFinal(data))
    }

    private fun unlock(text: String): ByteArray {
        val all = Seal.bytes(text)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, own(), GCMParameterSpec(128, all, 0, 12))
        return cipher.doFinal(all, 12, all.size - 12)
    }
}
