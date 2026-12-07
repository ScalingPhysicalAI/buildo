package expo.modules.livertp

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ConcurrentHashMap

// Native UDP receive + RTP/JPEG rebuild + drawing for the glasses' live
// video (see RtpReceiver / FrameHub / LiveVideoView). Used by the app's
// RtspJpegClient (src/lib/glasses/rtsp-client.ts), which still does the
// RTSP conversation itself.
class LiveRtpModule : Module() {
  private val receivers = ConcurrentHashMap<Int, RtpReceiver>()

  private val sink = object : RtpReceiver.Sink {
    override fun packets(port: Int, base64: String, count: Int) =
      sendEvent("onPackets", mapOf("port" to port, "data" to base64, "count" to count))

    override fun frame(port: Int, base64: String, rtpTimestamp: Long, receivedAt: Long) =
      sendEvent("onFrame", mapOf("port" to port, "jpeg" to base64, "rtpTimestamp" to rtpTimestamp.toDouble(), "receivedAt" to receivedAt.toDouble()))

    override fun stats(port: Int, packets: Long, frames: Long, incomplete: Int) =
      sendEvent("onStats", mapOf("port" to port, "packets" to packets.toDouble(), "frames" to frames.toDouble(), "incomplete" to incomplete))

    override fun error(port: Int, message: String) = sendEvent("onError", mapOf("port" to port, "message" to message))
  }

  override fun definition() = ModuleDefinition {
    Name("LiveRtp")
    Events("onPackets", "onFrame", "onStats", "onError")

    // Binds the UDP port (closing any earlier receiver on it) and starts receiving.
    Function("open") { port: Int, emitRaw: Boolean, emitFrames: Boolean ->
      receivers.remove(port)?.close()
      val r = RtpReceiver(port, emitRaw, emitFrames, sink)
      receivers[port] = r
      r.start()
    }

    Function("setSetupSsrc") { port: Int, ssrc: Double? ->
      receivers[port]?.setupSsrc = ssrc?.toLong()
    }

    Function("close") { port: Int ->
      receivers.remove(port)?.close()
    }

    OnDestroy {
      receivers.values.forEach { it.close() }
      receivers.clear()
    }

    View(LiveVideoView::class) {
      Prop("port") { view: LiveVideoView, port: Int? ->
        view.setPort(port)
      }
    }
  }
}
