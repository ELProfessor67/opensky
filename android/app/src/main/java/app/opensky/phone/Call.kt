package app.opensky.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import java.nio.ByteBuffer
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule

/** The direct, encrypted connection: microphone out, voice and screen in. */
class Call(
    private val context: Context,
    private val clock: Clock,
    private val signal: (JSONObject) -> Unit,
    private val data: (String) -> Unit,
    private val picture: (VideoTrack) -> Unit,
    /** Nothing once it's connected, and otherwise why it isn't. */
    private val state: (String?) -> Unit,
) {
    /** What the computer gets, with the addresses of this phone. */
    var answer: JSONObject? = null
        private set
    private var enough: (() -> Unit)? = null

    private val factory = factory(context)
    private var connection: PeerConnection? = null
    private var channel: DataChannel? = null
    private var voice: AudioTrack? = null
    private val source = factory.createAudioSource(MediaConstraints())
    private val mic = factory.createAudioTrack("mic", source)
    private val early = mutableListOf<IceCandidate>()
    private var ready = false
    private var over = false
    private var late: (() -> Unit)? = null
    private val sound = Sound(context)

    var muted = false
        set(value) {
            field = value
            if (!over) mic.setEnabled(!value)
        }

    var quiet = false
        set(value) {
            field = value
            if (!over) voice?.setEnabled(!value)
        }

    fun offer(message: JSONObject) {
        if (connection != null) return
        val options =
            PeerConnection.RTCConfiguration(servers(message.optJSONArray("ice"))).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            }
        turn = options.iceServers.any { it.password.isNotEmpty() }
        val connection = factory.createPeerConnection(options, Watcher()) ?: return down("no connection object")
        this.connection = connection
        sound.start()
        val offer = SessionDescription(SessionDescription.Type.OFFER, message.getString("sdp"))
        connection.setRemoteDescription(
            done {
                connection.transceivers.firstOrNull { it.mediaType == org.webrtc.MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO }?.let {
                    it.sender.setTrack(mic, false)
                    it.direction = RtpTransceiver.RtpTransceiverDirection.SEND_RECV
                }
                connection.createAnswer(
                    object : Quiet() {
                        override fun onCreateSuccess(answer: SessionDescription) {
                            clock.post {
                                if (over) return@post
                                connection.setLocalDescription(done {}, answer)
                                // Relays drop messages that come in a burst.
                                enough = clock.later(if (turn) 2500 else 1500) { reply(message.optInt("call")) }
                                number = message.optInt("call")
                                ready = true
                                early.forEach(connection::addIceCandidate)
                                early.clear()
                            }
                        }

                        override fun onCreateFailure(error: String?) = clock.post { down("no answer: $error") }
                    },
                    MediaConstraints(),
                )
            },
            offer,
        )
    }

    private var number = 0
    private var turn = false

    private fun reply(call: Int) {
        enough?.invoke()
        enough = null
        if (over || answer != null) return
        val sdp = connection?.localDescription?.description ?: return down("no answer")
        answer = JSONObject().put("t", "answer").put("call", call).put("sdp", sdp).also(signal)
    }

    fun ice(message: JSONObject) {
        val c = message.getJSONObject("c")
        val candidate = IceCandidate(c.optString("sdpMid"), c.optInt("sdpMLineIndex"), c.getString("candidate"))
        if (ready) connection?.addIceCandidate(candidate) else early += candidate
    }

    fun send(text: String) {
        channel?.send(DataChannel.Buffer(ByteBuffer.wrap(text.toByteArray()), false))
    }

    /** Whether both are on the same network, once that's known. */
    fun nearby(answer: (Boolean) -> Unit) {
        connection?.getStats { report ->
            val all = report.statsMap
            val pair = all.values.firstOrNull { it.type == "transport" }?.members?.get("selectedCandidatePairId")
            val members = all[pair]?.members ?: return@getStats
            val far = all[members["remoteCandidateId"]]?.members
            val ours = all[members["localCandidateId"]]?.members
            val address = (far?.get("address") ?: far?.get("ip"))?.toString() ?: ""
            val near = ours?.get("candidateType") != "relay" && far?.get("candidateType") != "relay" && isPrivate(address)
            clock.post { if (!over) answer(near) }
        }
    }

    fun close() {
        if (over) return
        over = true
        late?.invoke()
        enough?.invoke()
        sound.stop()
        channel?.unregisterObserver()
        connection?.dispose()
        mic.dispose()
        source.dispose()
    }

    private fun down(why: String) {
        if (!over) state(why)
    }

    private fun done(run: () -> Unit) =
        object : Quiet() {
            override fun onSetSuccess() = clock.post { if (!over) run() }

            override fun onSetFailure(error: String?) = clock.post { down("refused: $error") }
        }

    private open class Quiet : SdpObserver {
        override fun onCreateSuccess(answer: SessionDescription) {}

        override fun onSetSuccess() {}

        override fun onCreateFailure(error: String?) {}

        override fun onSetFailure(error: String?) {}
    }

    private inner class Watcher : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) =
            clock.post {
                val c =
                    JSONObject()
                        .put("candidate", candidate.sdp)
                        .put("sdpMid", candidate.sdpMid)
                        .put("sdpMLineIndex", candidate.sdpMLineIndex)
                if (!over && answer != null) signal(JSONObject().put("t", "ice").put("c", c))
            }

        override fun onConnectionChange(now: PeerConnection.PeerConnectionState) =
            clock.post {
                if (over) return@post
                late?.invoke()
                late = null
                when (now) {
                    PeerConnection.PeerConnectionState.FAILED, PeerConnection.PeerConnectionState.CLOSED ->
                        down("no direct way was found")
                    // Changing from Wi-Fi to mobile data takes a moment.
                    PeerConnection.PeerConnectionState.DISCONNECTED -> late = clock.later(8000) { down("the connection broke") }
                    else -> {}
                }
            }

        override fun onDataChannel(opened: DataChannel) =
            clock.post {
                if (over) return@post
                channel = opened
                opened.registerObserver(
                    object : DataChannel.Observer {
                        override fun onBufferedAmountChange(before: Long) {}

                        override fun onStateChange() {
                            val now = opened.state()
                            clock.post {
                                if (over) return@post
                                if (now == DataChannel.State.OPEN) state(null)
                                if (now == DataChannel.State.CLOSED) down("the channel closed")
                            }
                        }

                        override fun onMessage(buffer: DataChannel.Buffer) {
                            val bytes = ByteArray(buffer.data.remaining()).also(buffer.data::get)
                            clock.post { if (!over) data(String(bytes)) }
                        }
                    },
                )
                if (opened.state() == DataChannel.State.OPEN) state(null)
            }

        override fun onAddTrack(receiver: RtpReceiver, streams: Array<out MediaStream>) {
            val track = receiver.track()
            clock.post {
                if (over) return@post
                if (track is AudioTrack) voice = track.also { it.setEnabled(!quiet) }
                if (track is VideoTrack) picture(track)
            }
        }

        override fun onSignalingChange(now: PeerConnection.SignalingState) {}

        override fun onIceConnectionChange(now: PeerConnection.IceConnectionState) {}

        override fun onIceConnectionReceivingChange(now: Boolean) {}

        override fun onIceGatheringChange(now: PeerConnection.IceGatheringState) {
            if (now == PeerConnection.IceGatheringState.COMPLETE) clock.post { if (ready) reply(number) }
        }

        override fun onIceCandidatesRemoved(gone: Array<out IceCandidate>) {}

        override fun onAddStream(stream: MediaStream) {}

        override fun onRemoveStream(stream: MediaStream) {}

        override fun onRenegotiationNeeded() {}
    }

    companion object {
        val egl: EglBase by lazy { EglBase.create() }
        private var made: PeerConnectionFactory? = null

        private fun factory(context: Context): PeerConnectionFactory =
            made ?: run {
                val app = context.applicationContext
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions(),
                )
                val audio =
                    JavaAudioDeviceModule.builder(app)
                        .setUseHardwareAcousticEchoCanceler(JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported())
                        .setUseHardwareNoiseSuppressor(JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported())
                        .createAudioDeviceModule()
                PeerConnectionFactory.builder()
                    .setAudioDeviceModule(audio)
                    .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
                    .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
                    .createPeerConnectionFactory()
                    .also { made = it }
            }

        private fun servers(list: JSONArray?): List<PeerConnection.IceServer> =
            if (list == null) emptyList()
            else
                (0 until list.length()).map { i ->
                    val server = list.getJSONObject(i)
                    PeerConnection.IceServer.builder(server.getJSONArray("urls").strings())
                        .setUsername(server.optString("username"))
                        .setPassword(server.optString("credential"))
                        .createIceServer()
                }

        fun isPrivate(address: String) =
            Regex("""^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fe80|f[cd])""", RegexOption.IGNORE_CASE)
                .containsMatchIn(address)
    }
}

/** The loudspeaker, unless headphones are there. Puts everything back later. */
private class Sound(context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private var before = AudioManager.MODE_NORMAL
    private var focus: AudioFocusRequest? = null

    @Suppress("DEPRECATION")
    fun start() {
        before = audio.mode
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        val use =
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
        focus =
            AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(use)
                .build()
                .also(audio::requestAudioFocus)
        val own = setOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
        if (Build.VERSION.SDK_INT >= 31) {
            val devices = audio.availableCommunicationDevices
            val best = devices.firstOrNull { it.type !in own } ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            best?.let(audio::setCommunicationDevice)
        } else {
            val headset =
                setOf(
                    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                    AudioDeviceInfo.TYPE_WIRED_HEADSET,
                    AudioDeviceInfo.TYPE_USB_HEADSET,
                    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                )
            audio.isSpeakerphoneOn = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).none { it.type in headset }
        }
    }

    @Suppress("DEPRECATION")
    fun stop() {
        if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice() else audio.isSpeakerphoneOn = false
        audio.mode = before
        focus?.let(audio::abandonAudioFocusRequest)
        focus = null
    }
}
