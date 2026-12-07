package expo.modules.livertp

import android.util.Base64
import java.io.ByteArrayOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.SocketTimeoutException

// One RTSP client's UDP port, received on its own thread (the JS thread is
// never in the way of the live view):
//   - test-session packets (ssrc = setup ssrc XOR 1, plain RTP/JPEG; or every
//     packet on old firmware that has no ssrc) are rebuilt into JPEGs and
//     drawn (FrameHub), and sent to JS only when it asked for frames;
//   - every other packet (the encrypted recording stream) is passed to JS
//     raw, in batches, when it asked for packets -- the app saves those
//     untouched for the server.
// Same routing as the JS RtspJpegClient it replaces.
class RtpReceiver(
  val port: Int,
  private val emitRaw: Boolean,
  private val emitFrames: Boolean,
  private val sink: Sink
) : Thread("live-rtp-$port") {
  interface Sink {
    fun packets(port: Int, base64: String, count: Int)
    fun frame(port: Int, base64: String, rtpTimestamp: Long, receivedAt: Long)
    fun stats(port: Int, packets: Long, frames: Long, incomplete: Int)
    fun error(port: Int, message: String)
  }

  /** The SETUP response's ssrc; null = unknown (old firmware): everything is the "normal" stream. */
  @Volatile var setupSsrc: Long? = null

  @Volatile private var running = true
  // Not `.apply { bind(InetSocketAddress(port)) }`: inside apply, `port`
  // would be DatagramSocket.port (the remote port, -1 when unconnected).
  private val socket: DatagramSocket = DatagramSocket(null).also { s ->
    s.reuseAddress = true
    // Room for bursts while the phone is busy (the default is ~200 KB).
    s.receiveBufferSize = 4 * 1024 * 1024
    s.soTimeout = 40
    s.bind(InetSocketAddress(this.port))
  }
  private val assembler = JpegAssembler()
  private val batch = ByteArrayOutputStream(64 * 1024)
  private var batchCount = 0
  private var lastFlush = System.currentTimeMillis()
  private var packets = 0L
  private var frames = 0L
  private var lastStats = System.currentTimeMillis()

  init {
    isDaemon = true
  }

  fun close() {
    running = false
    try {
      socket.close()
    } catch (_: Throwable) {
    }
  }

  override fun run() {
    val buf = ByteArray(65536)
    val dp = DatagramPacket(buf, buf.size)
    while (running) {
      try {
        dp.setLength(buf.size)
        socket.receive(dp)
        packets++
        handle(buf, dp.length)
      } catch (_: SocketTimeoutException) {
        // fall through to the flush below
      } catch (e: Throwable) {
        if (running) sink.error(port, e.message ?: e.toString())
        break
      }
      val now = System.currentTimeMillis()
      if (batchCount > 0 && (now - lastFlush >= 30 || batch.size() >= 256 * 1024)) flush(now)
      if (now - lastStats >= 1000) {
        lastStats = now
        sink.stats(port, packets, frames, assembler.incomplete)
      }
    }
    if (batchCount > 0) flush(System.currentTimeMillis())
  }

  private fun flush(now: Long) {
    sink.packets(port, Base64.encodeToString(batch.toByteArray(), Base64.NO_WRAP), batchCount)
    batch.reset()
    batchCount = 0
    lastFlush = now
  }

  private fun handle(b: ByteArray, len: Int) {
    if (len < 12) return
    val b0 = b[0].toInt() and 0xff
    val csrc = b0 and 0x0f
    val hasExt = (b0 shr 4) and 1 == 1
    val b1 = b[1].toInt() and 0xff
    val marker = (b1 shr 7) == 1
    val pt = b1 and 0x7f
    val ts = ((b[4].toLong() and 0xff) shl 24) or ((b[5].toLong() and 0xff) shl 16) or ((b[6].toLong() and 0xff) shl 8) or (b[7].toLong() and 0xff)
    val ssrc = ((b[8].toLong() and 0xff) shl 24) or ((b[9].toLong() and 0xff) shl 16) or ((b[10].toLong() and 0xff) shl 8) or (b[11].toLong() and 0xff)
    var off = 12 + csrc * 4
    if (hasExt) {
      if (len < off + 4) return
      val words = ((b[off + 2].toInt() and 0xff) shl 8) or (b[off + 3].toInt() and 0xff)
      off += 4 + words * 4
    }
    if (off > len) return

    val setup = setupSsrc
    val isTest = setup != null && ssrc == (setup xor 1L)
    if (!isTest) {
      if (emitRaw) {
        batch.write((len shr 8) and 0xff)
        batch.write(len and 0xff)
        batch.write(b, 0, len)
        batchCount++
        return
      }
      if (setup != null) return
    }
    if (pt != 26) return
    val jpeg = assembler.push(b, off, len - off, ts, marker) ?: return
    frames++
    FrameHub.publish(port, jpeg)
    if (emitFrames) sink.frame(port, Base64.encodeToString(jpeg, Base64.NO_WRAP), ts, System.currentTimeMillis())
  }
}
