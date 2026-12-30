package com.onepiecebot.compresor

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.annotation.OptIn
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.OverlaySettings
import androidx.media3.common.util.Clock
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import androidx.media3.effect.Crop
import androidx.media3.effect.FrameDropEffect
import androidx.media3.effect.MatrixTransformation
import androidx.media3.effect.OverlayEffect
import androidx.media3.effect.Presentation
import androidx.media3.effect.ScaleAndRotateTransformation
import androidx.media3.effect.StaticOverlaySettings
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.transformer.AudioEncoderSettings
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultAssetLoaderFactory
import androidx.media3.transformer.DefaultDecoderFactory
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.InAppMp4Muxer
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.atomic.AtomicLong

/** Lee y comprime videos con los codificadores del celular, a través de Media3. */
@OptIn(UnstableApi::class)
class Motor(private val c: Context) {
    val carpeta = File(c.getExternalFilesDir(null) ?: c.filesDir, "tmp").apply { mkdirs() }
    private val hilo = Handler(Looper.getMainLooper())
    private var actual: Transformer? = null
    private var alCancelar: (() -> Unit)? = null
    private var serie = 0
    var demora = 60_000L

    private fun nuevo(ext: String) = File(carpeta, "${System.currentTimeMillis()}-${serie++}.$ext")

    fun hevc() = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any {
        it.isEncoder && it.isHardwareAccelerated && MimeTypes.VIDEO_H265 in it.supportedTypes
    }

    private fun <T> leer(uri: Uri, f: (MediaMetadataRetriever) -> T): T {
        val r = MediaMetadataRetriever()
        try {
            c.contentResolver.openFileDescriptor(uri, "r")!!.use { r.setDataSource(it.fileDescriptor) }
            return f(r)
        } finally {
            r.release()
        }
    }

    fun datos(uri: Uri): JSONObject {
        val x = MediaExtractor()
        var codec = ""
        var audio = false
        var fpsFormato = 0.0
        try {
            c.contentResolver.openFileDescriptor(uri, "r")!!.use { x.setDataSource(it.fileDescriptor) }
            for (i in 0 until x.trackCount) {
                val f = x.getTrackFormat(i)
                val mime = f.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("audio/")) audio = true
                if (mime.startsWith("video/") && codec.isEmpty()) {
                    codec = mime.removePrefix("video/")
                    if (f.containsKey(MediaFormat.KEY_FRAME_RATE)) fpsFormato = f.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble()
                }
            }
        } finally {
            x.release()
        }
        check(codec.isNotEmpty()) { "no se encontró video en el archivo" }
        return leer(uri) { r ->
            fun n(k: Int) = r.extractMetadata(k)?.toDoubleOrNull() ?: 0.0
            val w = n(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt()
            val h = n(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt()
            val girado = n(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION).toInt() % 180 != 0
            val dur = n(MediaMetadataRetriever.METADATA_KEY_DURATION) / 1000
            check(w > 0 && h > 0 && dur > 0) { "no se pudo leer el video" }
            val fps = n(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT) / dur
            JSONObject()
                .put("codec", mapOf("avc" to "H.264", "hevc" to "H.265").getOrDefault(codec, codec))
                .put("w", if (girado) h else w)
                .put("h", if (girado) w else h)
                .put("fps", listOf(fps, fpsFormato, 30.0).first { it >= 1 })
                .put("dur", dur)
                .put("audio", audio)
        }
    }

    /** Bitrate constante si el codificador lo acepta: con el variable, algunos celulares se pasan varias veces de lo pedido. */
    private fun modo(mime: String): Int {
        val todos = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter { it.isEncoder && mime in it.supportedTypes }
        val usados = todos.filter { it.isHardwareAccelerated }.ifEmpty { todos }
        val cbr = MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR
        val hay = usados.any { it.getCapabilitiesForType(mime).encoderCapabilities.isBitrateModeSupported(cbr) }
        return if (hay) cbr else MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR
    }

    /** Corre en el hilo principal. destino: dónde escribir, o null para un temporal. listo y error se llaman una sola vez.
     *  listo avisa además si el video quedó sin sonido cuando tenía que llevarlo. */
    fun convertir(uri: Uri, a: JSONObject, destino: File?, progreso: (Double) -> Unit, listo: (File, Boolean) -> Unit, error: (Throwable) -> Unit) {
        val g = a.getJSONObject("g")
        val limpio = a.getBoolean("clean")
        val salida = destino ?: nuevo("mp4")
        val mime = if (a.getBoolean("hevc")) MimeTypes.VIDEO_H265 else MimeTypes.VIDEO_H264
        // El motor solo informa porcentajes enteros, que en un video largo tardan minutos en cambiar. Para calcular bien
        // la hora de fin se mira por qué momento del video va
        val inicio = AtomicLong(-1)
        val ahora = AtomicLong(0)
        val reloj = MatrixTransformation { t ->
            inicio.compareAndSet(-1, t)
            ahora.set(t - inicio.get())
            Matrix()
        }
        val total = (a.getDouble("end") - a.getDouble("start")) * 1e6
        val clip = MediaItem.ClippingConfiguration.Builder()
            .setStartPositionMs((a.getDouble("start") * 1000).toLong())
            .setEndPositionMs((a.getDouble("end") * 1000).toLong())
            .build()
        val calidad = a.optDouble("crf", 0.0).toFloat()
        val turno = if (calidad > 0) X264.Turno() else null
        val item = EditedMediaItem.Builder(MediaItem.Builder().setUri(uri).setClippingConfiguration(clip).build())
            .setRemoveAudio(a.getBoolean("mute"))
            .setEffects(Effects(emptyList(), listOf(reloj) + efectos(a, g) + listOfNotNull(turno?.efecto)))
            .build()
        val composicion = Composition.Builder(EditedMediaItemSequence.Builder(item).build())
            // Los videos HDR se pasan a color normal, para que se vean bien en cualquier app
            .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
            .build()
        val delCelular = DefaultEncoderFactory.Builder(c)
            // Ajustes que Google probó en cada chip, como los cuadros B donde ahorran peso
            .setEnableCodecDbLite(true)
            .setRequestedVideoEncoderSettings(
                VideoEncoderSettings.Builder()
                    .setBitrate(a.getInt("rate"))
                    .setBitrateMode(modo(mime))
                    // Media3 pone un cuadro completo por segundo, que ocupa mucho
                    .setiFrameIntervalSeconds(5f)
                    .build(),
            )
            .setRequestedAudioEncoderSettings(AudioEncoderSettings.Builder().setBitrate(maxOf(a.getInt("sound"), 32000)).build())
            .build()
        val codificador = if (turno != null) X264.Fabrica(delCelular, turno, calidad, a.getInt("rate") / 1000) else delCelular
        val decodificador = DefaultDecoderFactory.Builder(c)
            .setEnableDecoderFallback(true)
            .setMediaCodecSelector(if (a.optBoolean("soft")) MediaCodecSelector.PREFER_SOFTWARE else MediaCodecSelector.DEFAULT)
            .build()
        val t = Transformer.Builder(c)
            .setVideoMimeType(mime)
            .setAudioMimeType(MimeTypes.AUDIO_AAC)
            .setEncoderFactory(codificador)
            .setAssetLoaderFactory(DefaultAssetLoaderFactory(c, decodificador, Clock.DEFAULT, null))
            // Media3 corta si pasan 25 segundos sin escribir nada; un celular lento o caliente puede tardar más
            .setMaxDelayBetweenMuxerSamplesMs(demora)
            // Verticales girados de verdad: con la marca de rotación, Telegram los recomprime
            .setPortraitEncodingEnabled(true)
            .setMuxerFactory(
                InAppMp4Muxer.Factory { if (limpio) it.clear() }
                    // Si no, reserva 400 KB vacíos en cada archivo: infla los videos cortos y arruina las mediciones
                    .setAttemptStreamableOutputEnabled(false),
            )
            .addListener(object : Transformer.Listener {
                override fun onCompleted(x: Composition, r: ExportResult) {
                    fin()
                    listo(salida, !a.getBoolean("mute") && r.audioMimeType == null && r.channelCount <= 0)
                }

                override fun onError(x: Composition, r: ExportResult, e: ExportException) {
                    fin()
                    salida.delete()
                    error(e)
                }
            })
            .build()
        actual = t
        alCancelar = {
            salida.delete()
            error(Exception("cancelado"))
        }
        try {
            t.start(composicion, salida.path)
        } catch (e: Exception) {
            fin()
            return error(e)
        }
        hilo.post(object : Runnable {
            override fun run() {
                if (actual !== t) return
                if (ahora.get() > 0) progreso(minOf(ahora.get() / total, 0.99))
                hilo.postDelayed(this, 500)
            }
        })
    }

    private fun fin() {
        actual = null
        alCancelar = null
    }

    fun cancelar() {
        val t = actual ?: return
        val f = alCancelar
        fin()
        t.cancel()
        f?.invoke()
    }

    /** Pasa a efectos de Media3 lo que calculó geo() en calc.js, en el mismo orden en que lo dibuja paint(). */
    private fun efectos(a: JSONObject, g: JSONObject): List<Effect> {
        val l = mutableListOf<Effect>()
        a.getString("portada").takeIf { it.isNotEmpty() }?.let {
            val b = Base64.decode(it, Base64.DEFAULT)
            l += OverlayEffect(listOf(Portada(BitmapFactory.decodeByteArray(b, 0, b.size))))
        }
        if (a.getInt("fps") > 0) l += FrameDropEffect.createDefaultFrameDropEffect(a.getInt("fps").toFloat())
        val rot = g.getInt("rot")
        // Media3 gira al revés que las agujas del reloj
        if (rot != 0) l += ScaleAndRotateTransformation.Builder().setRotationDegrees((360 - rot).toFloat()).build()
        if (g.getBoolean("mirror")) l += ScaleAndRotateTransformation.Builder().setScale(-1f, 1f).build()
        val w = g.getDouble("w")
        val h = g.getDouble("h")
        val rw = if (rot % 180 != 0) h else w
        val rh = if (rot % 180 != 0) w else h
        val dw = g.getInt("dw")
        val dh = g.getInt("dh")
        val k = g.getDouble("k")
        val mw = minOf(dw / k / rw, 1.0)
        val mh = minOf(dh / k / rh, 1.0)
        if (mw < 0.995 || mh < 0.995) {
            // En Media3 el cuadro va de -1 a 1, con el eje vertical hacia arriba
            val x = (g.getDouble("ox") * 2 / rw).coerceIn(mw - 1, 1 - mw)
            val y = (-g.getDouble("oy") * 2 / rh).coerceIn(mh - 1, 1 - mh)
            l += Crop((x - mw).toFloat(), (x + mw).toFloat(), (y - mh).toFloat(), (y + mh).toFloat())
        }
        l += Presentation.createForWidthAndHeight(dw, dh, Presentation.LAYOUT_STRETCH_TO_FIT)
        val anchoFinal = g.getInt("W")
        val altoFinal = g.getInt("H")
        if (anchoFinal != dw || altoFinal != dh) l += Presentation.createForWidthAndHeight(anchoFinal, altoFinal, Presentation.LAYOUT_SCALE_TO_FIT)
        return l
    }

    /** La portada tapa el primer medio segundo. */
    private class Portada(private val b: Bitmap) : BitmapOverlay() {
        private var inicio = -1L
        override fun getBitmap(t: Long) = b
        override fun getOverlaySettings(t: Long): OverlaySettings {
            if (inicio < 0) inicio = t
            return StaticOverlaySettings.Builder().setAlphaScale(if (t - inicio < 500_000) 1f else 0f).build()
        }
    }

    // ---------- Cuadros para medir la calidad ----------

    private fun gris(b: Bitmap): ByteArray {
        val s = if (b.config == Bitmap.Config.ARGB_8888) b else b.copy(Bitmap.Config.ARGB_8888, false)
        val p = IntArray(s.width * s.height)
        s.getPixels(p, 0, s.width, 0, 0, s.width, s.height)
        return ByteArray(p.size) { ((((p[it] shr 16) and 255) * 54 + ((p[it] shr 8) and 255) * 183 + (p[it] and 255) * 19) shr 8).toByte() }
    }

    private fun guardar(w: Int, h: Int, cuadros: List<ByteArray>): JSONObject {
        val f = nuevo("gris")
        f.outputStream().use { o -> cuadros.forEach(o::write) }
        return JSONObject().put("uri", Uri.fromFile(f).toString()).put("w", w).put("h", h)
    }

    /** Para cada momento, ese cuadro y el que le sigue. */
    fun pares(uri: Uri, ts: JSONArray, paso: Double, w: Int, h: Int) = leer(uri) { r ->
        fun en(us: Long, modo: Int) = gris(Bitmap.createScaledBitmap(checkNotNull(r.getScaledFrameAtTime(us, modo, w, h)) { "sin cuadro" }, w, h, true))
        guardar(w, h, (0 until ts.length()).flatMap { i ->
            val us = (ts.getDouble(i) * 1e6).toLong()
            listOf(en(us, MediaMetadataRetriever.OPTION_CLOSEST), en(us + (paso * 1e6).toLong() + 1000, MediaMetadataRetriever.OPTION_CLOSEST))
        })
    }

    /** Dos cuadros enteros de una muestra. */
    fun cuadros(uri: Uri) = leer(uri) { r ->
        // Por hora y no por número: con cuadros B, el número sigue el orden en que se guardaron
        val us = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong() * 1000
        val l = listOf(us / 2, us * 9 / 10).map { checkNotNull(r.getFrameAtTime(it, MediaMetadataRetriever.OPTION_CLOSEST)) { "sin cuadro" } }
        guardar(l[0].width, l[0].height, l.map(::gris))
    }
}
