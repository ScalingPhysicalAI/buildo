package expo.modules.livertp

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

// Receiver -> screen, per UDP port, with no queue: the newest JPEG replaces
// any not yet decoded, one decode runs at a time (its own thread), and the
// bitmap goes straight to the views showing that port. A slow phone drops
// frames; it never falls behind.
object FrameHub {
  private class Port {
    val views = CopyOnWriteArraySet<LiveVideoView>()
    val latest = AtomicReference<ByteArray?>(null)
    val busy = AtomicBoolean(false)
  }

  private val ports = ConcurrentHashMap<Int, Port>()
  private val decoder = Executors.newSingleThreadExecutor { r -> Thread(r, "live-rtp-decode").apply { isDaemon = true } }

  private fun port(p: Int) = ports.getOrPut(p) { Port() }

  fun attach(p: Int, view: LiveVideoView) {
    port(p).views.add(view)
  }

  fun detach(p: Int, view: LiveVideoView) {
    ports[p]?.views?.remove(view)
  }

  fun publish(p: Int, jpeg: ByteArray) {
    val st = ports[p] ?: return
    if (st.views.isEmpty()) return
    st.latest.set(jpeg)
    schedule(st)
  }

  private fun schedule(st: Port) {
    if (!st.busy.compareAndSet(false, true)) return
    decoder.execute {
      try {
        while (true) {
          val jpeg = st.latest.getAndSet(null) ?: break
          val bmp: Bitmap = try {
            BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)
          } catch (_: Throwable) {
            null
          } ?: continue
          for (v in st.views) v.show(bmp)
        }
      } finally {
        st.busy.set(false)
        // A frame that arrived between the last check and clearing `busy`.
        if (st.latest.get() != null) schedule(st)
      }
    }
  }
}
