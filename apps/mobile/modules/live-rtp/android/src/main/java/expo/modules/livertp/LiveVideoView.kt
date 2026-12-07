package expo.modules.livertp

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

// Draws the newest decoded frame for its port (FrameHub), scaled to fit,
// on a black background. Only the latest bitmap is kept; at most one redraw
// is pending at a time.
class LiveVideoView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var port: Int? = null
  private val next = AtomicReference<Bitmap?>(null)
  private val posted = AtomicBoolean(false)
  private var current: Bitmap? = null
  private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val src = Rect()
  private val dst = RectF()

  init {
    setWillNotDraw(false)
    setBackgroundColor(Color.BLACK)
  }

  fun setPort(p: Int?) {
    if (p == port) return
    port?.let { FrameHub.detach(it, this) }
    port = p
    if (p != null && isAttachedToWindow) FrameHub.attach(p, this)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    port?.let { FrameHub.attach(it, this) }
  }

  override fun onDetachedFromWindow() {
    port?.let { FrameHub.detach(it, this) }
    super.onDetachedFromWindow()
  }

  /** Any thread. */
  fun show(bmp: Bitmap) {
    next.set(bmp)
    if (posted.compareAndSet(false, true)) {
      postOnAnimation {
        posted.set(false)
        next.getAndSet(null)?.let { current = it }
        invalidate()
      }
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val b = current ?: return
    if (width == 0 || height == 0) return
    val scale = minOf(width.toFloat() / b.width, height.toFloat() / b.height)
    val w = b.width * scale
    val h = b.height * scale
    src.set(0, 0, b.width, b.height)
    dst.set((width - w) / 2f, (height - h) / 2f, (width + w) / 2f, (height + h) / 2f)
    canvas.drawBitmap(b, src, dst, paint)
  }
}
