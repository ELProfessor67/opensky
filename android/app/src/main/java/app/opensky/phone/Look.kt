package app.opensky.phone

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Outline
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewOutlineProvider
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView

/** Small builders with the look of design/prototype.html. */
class Look(private val context: Context) {
    fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()

    private fun color(id: Int) = context.getColor(id)

    private fun shape(color: Int, corner: Int = 100) =
        GradientDrawable().apply {
            setColor(color)
            cornerRadius = dp(corner).toFloat()
        }

    private fun pressable(view: View, back: GradientDrawable) {
        view.background = RippleDrawable(ColorStateList.valueOf(color(R.color.fill_hover)), back, null)
    }

    fun column() =
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(16), dp(20), dp(20))
        }

    fun space(): View = Space(context).apply { layoutParams = LinearLayout.LayoutParams(1, 0, 1f) }

    private fun text(words: CharSequence, size: Float, color: Int, strong: Boolean = false) =
        TextView(context).apply {
            text = words
            textSize = size
            setTextColor(color(color))
            textDirection = View.TEXT_DIRECTION_FIRST_STRONG
            if (strong) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        }

    fun title(words: String, size: Float = 26f) = text(words, size, R.color.text, true).apply { isAccessibilityHeading(this) }

    private fun isAccessibilityHeading(view: View) {
        if (android.os.Build.VERSION.SDK_INT >= 28) view.isAccessibilityHeading = true
    }

    fun words(words: String, size: Float = 15f) =
        text(words, size, R.color.text_2).apply { setPadding(0, dp(8), 0, 0) }

    fun middle(words: String, size: Float, strong: Boolean) =
        text(words, size, if (strong) R.color.text else R.color.text_2, strong).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(-1, -2)
            if (!strong) setPadding(0, dp(8), 0, 0)
        }

    private fun button(words: String, main: Boolean, run: () -> Unit) =
        Button(context).apply {
            text = words
            isAllCaps = false
            textSize = 15f
            stateListAnimator = null
            setTextColor(color(if (main) R.color.on_light else R.color.text))
            pressable(this, shape(color(if (main) R.color.text else R.color.fill)))
            minHeight = dp(50)
            setOnClickListener { run() }
        }

    fun mainButton(words: String, run: () -> Unit) = button(words, true, run)

    fun mainButton(words: Int, run: () -> Unit) = button(context.getString(words), true, run)

    fun quietButton(words: String, run: () -> Unit) = button(words, false, run)

    fun quietButton(words: Int, run: () -> Unit) = button(context.getString(words), false, run)

    fun linkButton(words: String, run: () -> Unit) =
        text(words, 14f, R.color.text_2).apply {
            setPadding(dp(12), dp(12), 0, dp(12))
            setOnClickListener { run() }
        }

    fun row(vararg views: View) =
        LinearLayout(context).apply {
            setPadding(0, dp(12), 0, 0)
            views.forEachIndexed { i, view ->
                addView(view, LinearLayout.LayoutParams(0, -2, 1f).apply { if (i > 0) marginStart = dp(9) })
            }
        }

    fun icon(id: Int, size: Int, tint: Int = R.color.text) =
        ImageView(context).apply {
            setImageResource(id)
            imageTintList = ColorStateList.valueOf(color(tint))
            scaleType = ImageView.ScaleType.CENTER
            layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
        }

    private fun status(ok: Boolean) =
        icon(if (ok) R.drawable.ic_ok else R.drawable.ic_off, 24, R.color.on_light).apply {
            background = shape(color(if (ok) R.color.ok else R.color.warn))
            scaleType = ImageView.ScaleType.FIT_CENTER
        }

    private fun twoLines(first: String, second: String) =
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(text(first, 16f, R.color.text))
            if (second.isNotEmpty()) addView(text(second, 13f, R.color.text_2))
        }

    fun item(name: String, detail: String, ok: Boolean) =
        LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(64)
            pressable(this, shape(0, 10))
            addView(status(ok))
            addView(twoLines(name, detail), LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(12) })
        }

    fun head(name: String, where: String, end: View) =
        LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(status(true))
            addView(twoLines(name, where), LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(10) })
            addView(end)
        }

    fun orb(on: Boolean, id: Int): View {
        val icon = icon(id, 180)
        icon.scaleType = ImageView.ScaleType.FIT_CENTER
        icon.setPadding(dp(62), dp(62), dp(62), dp(62))
        icon.layoutParams = LinearLayout.LayoutParams(dp(180), dp(180)).apply { gravity = Gravity.CENTER_HORIZONTAL }
        val ball =
            if (on)
                GradientDrawable(
                    GradientDrawable.Orientation.TL_BR,
                    intArrayOf(color(R.color.ice), color(R.color.sky), color(R.color.indigo)),
                )
            else GradientDrawable().apply { setColor(color(R.color.fill)) }
        ball.shape = GradientDrawable.OVAL
        val ring = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(if (on) 0x2466D7FF else 0)
        }
        icon.background = LayerDrawable(arrayOf(ring, ball)).apply { setLayerInset(1, dp(16), dp(16), dp(16), dp(16)) }
        return icon
    }

    fun round(id: Int, name: String, on: Boolean, run: () -> Unit) =
        icon(id, 54, if (on) R.color.on_light else R.color.text).apply {
            pressable(this, shape(color(if (on) R.color.text else R.color.fill)))
            contentDescription = name
            (layoutParams as LinearLayout.LayoutParams).setMargins(dp(5), 0, dp(5), 0)
            setOnClickListener { run() }
        }

    fun key(id: Int, name: String, on: Boolean, run: () -> Unit) =
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(round(id, name, on, run))
            addView(text(name, 13f, R.color.text_2).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                setPadding(0, dp(7), 0, 0)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            })
        }

    fun keys(vararg keys: View) =
        LinearLayout(context).apply { keys.forEach { addView(it, LinearLayout.LayoutParams(0, -2, 1f)) } }

    fun floating() =
        LinearLayout(context).apply {
            setPadding(dp(6), dp(8), dp(6), dp(8))
            background = shape(0xE61A2A4D.toInt(), 40)
        }

    fun live(words: String) =
        floating().apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(status(true))
            addView(text(words, 13f, R.color.text).apply { setPadding(dp(8), 0, dp(8), 0) })
        }

    fun rounded(view: View, corner: Int) {
        view.clipToOutline = true
        view.outlineProvider =
            object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) =
                    outline.setRoundRect(0, 0, view.width, view.height, dp(corner).toFloat())
            }
    }
}
