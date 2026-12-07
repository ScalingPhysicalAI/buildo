package expo.modules.livertp

import java.io.ByteArrayOutputStream

// RFC 2435 RTP/JPEG -> complete JPEG files. A line-for-line port of the
// app's src/lib/glasses/rtp-jpeg.ts + RtspJpegClient's reassembly (itself
// checked against the device team's rtp_jpeg.py): fragments are collected by
// offset and a frame is only built when they are contiguous from 0, so a lost
// packet drops the frame instead of producing a garbled image.
class JpegAssembler {
  private var currentTs: Long = -1
  private val fragments = java.util.TreeMap<Int, ByteArray>()
  private var type = 0
  private var width = 0
  private var height = 0
  private var quant: List<ByteArray>? = null

  var incomplete = 0
    private set

  /** Feeds one RTP payload (after the RTP header); returns a JPEG when `marker` completes a frame. */
  fun push(payload: ByteArray, off: Int, len: Int, timestamp: Long, marker: Boolean): ByteArray? {
    if (len < 8) return null
    val p = off
    val fragmentOffset = ((payload[p + 1].toInt() and 0xff) shl 16) or ((payload[p + 2].toInt() and 0xff) shl 8) or (payload[p + 3].toInt() and 0xff)
    val t = payload[p + 4].toInt() and 0xff
    val q = payload[p + 5].toInt() and 0xff
    val w = (payload[p + 6].toInt() and 0xff) * 8
    val h = (payload[p + 7].toInt() and 0xff) * 8
    if (t >= 64 || w == 0 || h == 0) return null

    if (timestamp != currentTs) {
      if (fragments.isNotEmpty()) incomplete++
      currentTs = timestamp
      fragments.clear()
      quant = null
    }

    var o = p + 8
    val end = p + len
    if (fragmentOffset == 0) {
      type = t
      width = w
      height = h
      if (q >= 128) {
        if (end < o + 4) return null
        val precision = payload[o + 1].toInt() and 0xff
        val qlen = ((payload[o + 2].toInt() and 0xff) shl 8) or (payload[o + 3].toInt() and 0xff)
        o += 4
        if (qlen > 0) {
          if (end < o + qlen) return null
          val table = payload.copyOfRange(o, o + qlen)
          o += qlen
          quant = if (precision == 0 && qlen == 128) listOf(table.copyOfRange(0, 64), table.copyOfRange(64, 128)) else listOf(table)
        }
      } else {
        val scaled = makeQuantTables(q)
        quant = listOf(scaled.copyOfRange(0, 64), scaled.copyOfRange(64, 128))
      }
    }
    fragments[fragmentOffset] = payload.copyOfRange(o, end)

    if (!marker) return null
    val tables = quant
    val frags = ArrayList(fragments.entries)
    fragments.clear()
    currentTs = -1
    quant = null
    if (tables == null) {
      incomplete++
      return null
    }
    val scan = ByteArrayOutputStream()
    var expected = 0
    for ((offset, data) in frags) {
      if (offset != expected) {
        incomplete++
        return null
      }
      scan.write(data)
      expected += data.size
    }
    return buildJpeg(scan.toByteArray(), width, height, tables, type)
  }

  companion object {
    private val LUMA_Q = intArrayOf(
      16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40,
      26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
      56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87,
      95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99
    )
    private val CHROMA_Q = intArrayOf(
      17, 18, 18, 24, 21, 24, 47, 26, 26, 47, 99, 66, 56, 66, 99, 99,
      99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
      99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
      99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99
    )

    fun makeQuantTables(q: Int): ByteArray {
      val f = q.coerceIn(1, 99)
      val s = if (f < 50) 5000 / f else 200 - 2 * f
      val out = ByteArray(128)
      for (i in 0 until 64) out[i] = ((LUMA_Q[i] * s + 50) / 100).coerceIn(1, 255).toByte()
      for (i in 0 until 64) out[64 + i] = ((CHROMA_Q[i] * s + 50) / 100).coerceIn(1, 255).toByte()
      return out
    }

    private fun bytes(vararg v: Int) = ByteArray(v.size) { v[it].toByte() }

    private val LUM_DC_CODELENS = bytes(0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0)
    private val LUM_DC_SYMBOLS = bytes(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11)
    private val LUM_AC_CODELENS = bytes(0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d)
    private val LUM_AC_SYMBOLS = bytes(
      0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
      0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
      0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
      0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
      0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
      0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
      0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
      0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
      0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
      0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
      0xf9, 0xfa
    )
    private val CHM_DC_CODELENS = bytes(0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0)
    private val CHM_DC_SYMBOLS = bytes(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11)
    private val CHM_AC_CODELENS = bytes(0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77)
    private val CHM_AC_SYMBOLS = bytes(
      0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
      0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
      0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
      0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
      0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
      0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
      0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
      0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
      0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
      0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
      0xf9, 0xfa
    )

    private fun ByteArrayOutputStream.u16(v: Int) {
      write((v shr 8) and 0xff)
      write(v and 0xff)
    }

    private fun ByteArrayOutputStream.dqt(table: ByteArray, no: Int) {
      write(0xff); write(0xdb); u16(2 + 1 + table.size); write(no); write(table)
    }

    private fun ByteArrayOutputStream.dht(codelens: ByteArray, symbols: ByteArray, no: Int, cls: Int) {
      write(0xff); write(0xc4); u16(2 + 1 + codelens.size + symbols.size); write((cls shl 4) or no); write(codelens); write(symbols)
    }

    fun buildJpeg(scan: ByteArray, width: Int, height: Int, quant: List<ByteArray>, type: Int): ByteArray {
      val luma = quant.getOrNull(0) ?: ByteArray(64)
      val chroma = quant.getOrNull(1) ?: luma
      val out = ByteArrayOutputStream(scan.size + 700)
      out.write(0xff); out.write(0xd8)
      out.dqt(luma, 0)
      out.dqt(chroma, 1)
      val lumaSampling = if ((type and 63) == 0) 0x21 else 0x22
      out.write(bytes(0xff, 0xc0, 0x00, 17, 8, (height shr 8) and 0xff, height and 0xff, (width shr 8) and 0xff, width and 0xff, 3, 0, lumaSampling, 0, 1, 0x11, 1, 2, 0x11, 1))
      out.dht(LUM_DC_CODELENS, LUM_DC_SYMBOLS, 0, 0)
      out.dht(LUM_AC_CODELENS, LUM_AC_SYMBOLS, 0, 1)
      out.dht(CHM_DC_CODELENS, CHM_DC_SYMBOLS, 1, 0)
      out.dht(CHM_AC_CODELENS, CHM_AC_SYMBOLS, 1, 1)
      out.write(bytes(0xff, 0xda, 0x00, 12, 3, 0, 0x00, 1, 0x11, 2, 0x11, 0, 63, 0))
      out.write(scan)
      out.write(0xff); out.write(0xd9)
      return out.toByteArray()
    }
  }
}
