package expo.modules.localhotspot

import android.content.Context
import android.location.LocationManager
import android.net.wifi.WifiManager
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.NetworkInterface
import java.util.Collections

// Android's local-only hotspot is the API meant for exactly this case: an app
// creating a short-lived, no-internet WiFi AP for a peer device to join (the
// same mechanism backing things like "connect to my wireless camera"). It is
// NOT the user-facing Personal Hotspot/tethering feature.
//
// Requires CHANGE_WIFI_STATE + ACCESS_WIFI_STATE (manifest) and
// ACCESS_FINE_LOCATION (runtime) -- the JS side is expected to have already
// requested ACCESS_FINE_LOCATION via PermissionsAndroid before calling
// startHotspot(); this module surfaces ERR_PERMISSION if it hasn't.
//
// Android only ever allows one LocalOnlyHotspot reservation system-wide at a
// time.
class LocalHotspotModule : Module() {
  private var reservation: WifiManager.LocalOnlyHotspotReservation? = null

  override fun definition() = ModuleDefinition {
    Name("LocalHotspot")

    AsyncFunction("startHotspot") { promise: expo.modules.kotlin.Promise ->
      startHotspot(promise)
    }

    AsyncFunction("stopHotspot") {
      reservation?.close()
      reservation = null
    }

    Function("isSupported") { true }

    Function("isLocationEnabled") {
      isLocationServicesEnabled(appContext.reactContext?.applicationContext)
    }

    // For manual-hotspot mode (see shared-hotspot.ts): the user turns on
    // their phone's own regular Hotspot/tethering by hand, outside this
    // module's control, so there's no reservation callback to read a
    // gateway IP from the way startHotspot() gets one. Deliberately uses
    // ONLY the strict named-interface scan, not findGatewayIp()'s looser
    // private-IP fallback -- see findGatewayIp()'s own comment for why
    // that fallback alone made this always report "found" even with no
    // hotspot running (an ordinary Wi-Fi connection is commonly on
    // 192.168.x.x too). Returns null when nothing matches -- the only
    // thing this result is used for is telling "hotspot genuinely isn't
    // up yet" apart from "found it", and a guessed fallback is actively
    // wrong for that (the same class of bug as the EADDRNOTAVAIL fix
    // fixed elsewhere this session).
    AsyncFunction("detectApGatewayIp") { promise: expo.modules.kotlin.Promise ->
      promise.resolve(findNamedApInterfaceIp())
    }
  }

  private fun startHotspot(promise: expo.modules.kotlin.Promise) {
    val context = appContext.reactContext?.applicationContext
    if (context == null) {
      promise.reject("ERR_NO_WIFI_MANAGER", "No application context available", null)
      return
    }
    val wifiManager = context.getSystemService(Context.WIFI_SERVICE) as? WifiManager

    if (wifiManager == null) {
      promise.reject("ERR_NO_WIFI_MANAGER", "WifiManager is unavailable on this device", null)
      return
    }

    // startLocalOnlyHotspot() throws SecurityException if system Location
    // Services is off -- even when ACCESS_FINE_LOCATION is granted. This is
    // the actual cause behind most "permission" failures users report after
    // already granting the app permission, so it's checked and reported
    // distinctly instead of lumping it in with a real permission denial.
    if (!isLocationServicesEnabled(context)) {
      promise.reject(
        "ERR_LOCATION_SERVICES_DISABLED",
        "Turn on Location in your phone's system settings (not just the app permission) -- Android requires it to be on to create a hotspot.",
        null
      )
      return
    }

    // Android only allows ONE active LocalOnlyHotspot request per app,
    // system-wide -- and this native module instance (and its `reservation`
    // field) survives a JS-only reload (Fast Refresh, remounting the debug
    // screen, a crash that only killed the JS layer), unlike GlassesLink's
    // own `hotspotActive` flag, which resets to false on every single one of
    // those. So after any such reload, a fresh JS session can easily believe
    // "no hotspot is running" while Android still has one open from before --
    // and the next startHotspot() call then fails with exactly
    // "IllegalStateException: Caller already has an active LocalOnlyHotspot
    // request". Closing whatever we're still holding before asking for a new
    // one fixes the common case; the IllegalStateException catch below is
    // the fallback for when Android holds one we have no reference to at all
    // (only a full app kill, not just a JS reload, actually releases that).
    reservation?.close()
    reservation = null

    // A fixed SSID/passphrase turned out not to be possible: there IS a
    // public startLocalOnlyHotspotWithConfiguration(SoftApConfiguration,
    // Executor, Callback) method, but SoftApConfiguration.Builder's own
    // setSsid()/setPassphrase()/setWifiSsid() are absent from the public SDK
    // stub entirely (checked directly against
    // $ANDROID_HOME/platforms/android-36/android.jar -- only setChannels()
    // is public there) -- they're restricted to system apps, confirmed by
    // the compiler itself, not just docs. A regular app genuinely cannot
    // choose this hotspot's identity; the OS always generates a new random
    // one per call. That's fine in practice: GlassesSession already resends
    // whatever credentials exist over BLE every time a recording starts, so
    // this is invisible to the user either way -- just not literally the
    // same network name each time.
    val callback = object : WifiManager.LocalOnlyHotspotCallback() {
      override fun onStarted(res: WifiManager.LocalOnlyHotspotReservation) {
        reservation = res

        @Suppress("DEPRECATION")
        val config = res.wifiConfiguration
        val ssid = config?.SSID?.trim('"') ?: ""
        val password = config?.preSharedKey?.trim('"') ?: ""

        promise.resolve(
          mapOf(
            "ssid" to ssid,
            "password" to password,
            "gatewayIp" to findGatewayIp()
          )
        )
      }

      override fun onStopped() {
        reservation = null
      }

      override fun onFailed(reason: Int) {
        reservation = null
        promise.reject("ERR_HOTSPOT_FAILED", "startLocalOnlyHotspot failed, reason=$reason", null)
      }
    }

    try {
      // A 2.4GHz-forcing attempt lived here briefly (startLocalOnlyHotspot
      // WithConfiguration + SoftApConfiguration.setChannels, chasing a
      // hypothesis that some phones default this hotspot to 5GHz and the
      // board can't join it at all). Reverted: on a Pixel 6a it reproduced,
      // twice in a row, a WORSE failure -- the board got a real DHCP lease
      // (BLE's own "got-ip" events confirmed it) but its TCP connection to
      // the phone's command-port listener never arrived at all (confirmed
      // by a log line added right at that listener's accept() that never
      // once fired across either attempt). That's the configured-hotspot
      // code path doing something to inbound reachability on this device
      // that the plain call below never did in the entire rest of this
      // project's testing -- not worth it for a band theory that was never
      // actually confirmed as a real failure cause in the first place.
      wifiManager.startLocalOnlyHotspot(callback, null)
    } catch (e: SecurityException) {
      // Apps targeting API 33+ need NEARBY_WIFI_DEVICES here, not just
      // ACCESS_FINE_LOCATION -- a SecurityException with both already
      // granted at the Android-settings level usually means the manifest
      // is still missing NEARBY_WIFI_DEVICES (or the dev client predates
      // adding it and needs a rebuild).
      promise.reject(
        "ERR_PERMISSION",
        "ACCESS_FINE_LOCATION and (on Android 13+) NEARBY_WIFI_DEVICES are both required before starting the hotspot",
        e
      )
    } catch (e: IllegalStateException) {
      // Means Android still has an active reservation from this app that
      // the reservation?.close() above didn't actually reach -- a JS reload
      // can't fully explain this one (that case is handled above), so this
      // is most likely a reservation orphaned by a real process kill at
      // exactly the wrong moment. Only a full app restart releases it.
      promise.reject(
        "ERR_ALREADY_ACTIVE",
        "Android still has a hotspot request open from this app that this session has no handle to. Fully close and reopen the app (not just reload) to clear it.",
        e
      )
    }
  }

  private fun isLocationServicesEnabled(context: Context?): Boolean {
    if (context == null) return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val locationManager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      locationManager?.isLocationEnabled ?: false
    } else {
      @Suppress("DEPRECATION")
      val mode = Settings.Secure.getInt(context.contentResolver, Settings.Secure.LOCATION_MODE, Settings.Secure.LOCATION_MODE_OFF)
      mode != Settings.Secure.LOCATION_MODE_OFF
    }
  }

  // LocalOnlyHotspot has no official "get my gateway IP" accessor. The
  // interface it creates is conventionally 192.168.49.1 (the same range
  // WiFi Direct uses), but that has drifted on some OEM builds, so this
  // looks for the actual AP/P2P interface first and only falls back to the
  // documented default if nothing matches by name.
  //
  // That hardcoded default used to be the ONLY fallback, which is exactly
  // the bug a device log caught directly: this returned "192.168.49.1"
  // (the hardcoded value, not anything actually read off an interface --
  // no "ap"/"wlan1"/"swlan"-prefixed interface matched that run, on that
  // Android version/OEM), the app dutifully told the RTSP client to bind
  // its outbound connection to that exact address, and the bind failed
  // with "EADDRNOTAVAIL: Cannot assign requested address" because the
  // phone genuinely didn't have that IP on ANY interface at the time --
  // it's a guess, not a value confirmed to exist. Now it keeps a second
  // candidate while scanning: the first REAL, currently-present private
  // (192.168.x.x -- LocalOnlyHotspot's own conventional range) address on
  // any interface, prefix match or not. A real address that's merely an
  // imperfect guess at *which* interface is the hotspot still binds fine;
  // a hardcoded string that doesn't exist on the device never can.
  // findGatewayIp() is only ever called right after startLocalOnlyHotspot()
  // itself just reported success, so there's no ambiguity about whether a
  // hotspot exists -- the loose private-IP fallback below is safe there.
  // detectApGatewayIp() has no such guarantee (the manual-hotspot path
  // calls it to find out WHETHER a hotspot is up at all, possibly while
  // the phone is just on ordinary home/office Wi-Fi) and must not share
  // it: a plain STA connection to a router is *commonly* on a 192.168.x.x
  // subnet too, so that fallback alone made detectApGatewayIp() report
  // "found" even with no hotspot running at all (confirmed 2026-12-03).
  // Only the named-interface match is strict enough to mean the real
  // thing for that case.
  private fun findGatewayIp(): String {
    return findNamedApInterfaceIp() ?: findAnyPrivateIp() ?: DEFAULT_GATEWAY_IP
  }

  // Strict: only an interface whose name actually looks like an AP/P2P
  // one. LocalOnlyHotspot and the regular Hotspot/tethering feature share
  // the same underlying SoftAP stack, so this is expected to name its
  // interface the same way for either one.
  private fun findNamedApInterfaceIp(): String? {
    val apInterfacePrefixes = listOf("ap", "wlan1", "swlan")
    try {
      for (iface in Collections.list(NetworkInterface.getNetworkInterfaces())) {
        val name = iface.name.lowercase()
        if (!apInterfacePrefixes.any { name.startsWith(it) }) continue
        for (addr in Collections.list(iface.inetAddresses)) {
          if (addr.isLoopbackAddress || addr.hostAddress?.contains(":") == true) continue
          return addr.hostAddress ?: continue
        }
      }
    } catch (_: Exception) {
      // fall through
    }
    return null
  }

  // Loose: the first real, currently-present private (192.168.x.x --
  // LocalOnlyHotspot's own conventional range) address on ANY interface,
  // prefix match or not. Only safe to use when the caller already knows a
  // hotspot exists (see findGatewayIp()'s own comment) -- it also matches
  // an ordinary Wi-Fi client connection to a home/office router.
  private fun findAnyPrivateIp(): String? {
    try {
      for (iface in Collections.list(NetworkInterface.getNetworkInterfaces())) {
        for (addr in Collections.list(iface.inetAddresses)) {
          if (addr.isLoopbackAddress || addr.hostAddress?.contains(":") == true) continue
          val ip = addr.hostAddress ?: continue
          if (ip.startsWith("192.168.")) return ip
        }
      }
    } catch (_: Exception) {
      // fall through
    }
    return null
  }

  companion object {
    private const val DEFAULT_GATEWAY_IP = "192.168.49.1"
  }
}
