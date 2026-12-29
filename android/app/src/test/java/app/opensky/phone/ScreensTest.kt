package app.opensky.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Draws every screen that needs no camera and no computer, and keeps a picture in build/screens. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h860dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ScreensTest {
    private fun set(name: String, value: Any?) =
        Remote::class.java.getDeclaredField(name).run {
            isAccessible = true
            set(Remote, value)
        }

    @Suppress("UNCHECKED_CAST")
    private fun visits() =
        Remote::class.java.getDeclaredField("visits").run {
            isAccessible = true
            get(Remote) as MutableList<Visit>
        }

    private val computer = Computer("a", "Work laptop", ByteArray(32) { 7 }, emptyList(), 0, emptyList())

    @Before
    fun open() {
        Remote.open(RuntimeEnvironment.getApplication())
    }

    @After
    fun reset() {
        set("step", Remote.Step.IDLE)
        set("question", null)
        visits().clear()
        set("visit", null)
        set("listening", false)
        set("reply", "")
        set("carry", "")
        set("said", "")
        set("wantsScreen", false)
        set("refused", false)
    }

    private fun known(): Visit =
        Visit(computer, Remote.clock, {}, { _, _ -> }).also {
            visits().add(it)
            set("visit", it)
        }

    private fun all(view: View): List<View> =
        listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { all(view.getChildAt(it)) } else emptyList()

    private fun draw(name: String, check: (List<View>) -> Unit = {}) {
        Robolectric.buildActivity(MainActivity::class.java).use { window ->
            val activity = window.setup().get()
            shadowOf(activity.mainLooper).idle()
            val root = activity.window.decorView
            val picture = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
            root.draw(Canvas(picture))
            val file = File("build/screens/$name.png").apply { parentFile!!.mkdirs() }
            file.outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
            check(all(root))
        }
    }

    private fun List<View>.words() = filterIsInstance<TextView>().map { it.text.toString() }

    private fun List<View>.button(words: String) = filterIsInstance<Button>().single { it.text.toString() == words }

    @Test
    fun list() {
        known()
        draw("list") { assertTrue("Work laptop" in it.words()) }
    }

    @Test
    fun talking() {
        known()
        set("step", Remote.Step.CONNECTED)
        set("listening", true)
        draw("talk") { assertTrue("Listening" in it.words()) }
        set("said", "What changed in my budget?")
        set("reply", "You’re \$205 over this month, mostly on groceries.")
        set("listening", false)
        draw("reply") { assertTrue("What changed in my budget?" in it.words()) }
    }

    @Test
    fun `a paused request can go on from here`() {
        known()
        set("step", Remote.Step.CONNECTED)
        set("listening", true)
        set("said", "Paused. You took over.")
        draw("paused-none") { assertTrue("Carry on" !in it.words()) }
        set("carry", "Carry on")
        draw("paused") { assertTrue(it.button("Carry on").isEnabled) }
        draw("paused") { it.button("Carry on").performClick() }
        // One touch is enough, and the button is gone at once.
        assertEquals("", Remote.carry)
        set("carry", "Carry on")
        set("wantsScreen", true)
        draw("paused-screen") { assertTrue("Carry on" in it.words()) }
    }

    @Test
    fun `the screen before its first picture`() {
        known()
        set("step", Remote.Step.CONNECTED)
        set("wantsScreen", true)
        draw("screen")
    }

    private fun question(allow: Boolean, details: String) =
        Remote.Question("q", "Send this message?", details, "Don’t send", "Allow", allow, null)

    @Test
    fun `a question can be allowed once all of it was seen`() {
        known()
        set("step", Remote.Step.CONNECTED)
        set("question", question(true, "To Sara: I’ll be there at six."))
        draw("ask") { assertTrue(it.button("Allow").isEnabled) }
        set("question", question(true, "One more line.\n".repeat(120)))
        draw("ask-long") { assertEquals(false, it.button("Read to the end first").isEnabled) }
    }

    @Test
    fun `paying can only be refused here`() {
        known()
        set("step", Remote.Step.CONNECTED)
        set("question", question(false, "\$84.20 to Northwind"))
        draw("pay") { views -> assertEquals(listOf("Don’t send"), views.filterIsInstance<Button>().map { it.text.toString() }) }
    }

    @Test
    fun `lost, refused and no camera say what to do`() {
        draw("camera-off")
        known()
        set("step", Remote.Step.LOST)
        draw("lost") { assertTrue("Connect again" in it.words()) }
        set("step", Remote.Step.IDLE)
        set("refused", true)
        draw("refused")
    }
}
