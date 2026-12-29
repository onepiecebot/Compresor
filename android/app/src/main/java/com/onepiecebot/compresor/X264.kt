package com.onepiecebot.compresor

import android.graphics.Matrix
import android.graphics.PixelFormat
import android.media.Image
import android.media.ImageReader
import android.media.MediaCodec
import android.media.metrics.LogSessionId
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import androidx.annotation.OptIn
import androidx.media3.common.ColorInfo
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.effect.MatrixTransformation
import androidx.media3.transformer.Codec
import androidx.media3.transformer.ExportException
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * El compresor x264 (el de FFShare), presentado a Media3 como si fuera un codificador del celular.
 * Trabaja con el procesador y no con el chip de video: tarda más, pero con el mismo peso se ve bastante mejor.
 * Mantiene pareja la calidad y deja que el peso cambie según la escena.
 */
@OptIn(UnstableApi::class)
class X264(formato: Format, private val turno: Turno, calidad: Float, topeKbps: Int) : Codec {
    private class Paquete(val datos: ByteBuffer, val us: Long, val clave: Boolean)

    /**
     * Android descarta un cuadro si llega otro antes de que se lea. Este efecto va último y frena el dibujo
     * hasta que x264 tomó el cuadro anterior.
     */
    class Turno {
        private val libre = Semaphore(1)
        @Volatile var dibujados = 0
            private set
        @Volatile var cerrado = false
        val efecto = MatrixTransformation {
            while (!cerrado && !libre.tryAcquire(100, TimeUnit.MILLISECONDS)) Unit
            dibujados++
            Matrix()
        }

        fun tomado() = libre.release()
    }

    private val config = formato.buildUpon().setSampleMimeType(MimeTypes.VIDEO_H264).setColorInfo(ColorInfo.SDR_BT709_LIMITED).build()
    private val id: Long
    private val salida: Format
    private val lector = ImageReader.newInstance(formato.width, formato.height, PixelFormat.RGBA_8888, 3)
    private val hilo = HandlerThread("x264", Process.THREAD_PRIORITY_DEFAULT)
    private val cola = ConcurrentLinkedQueue<Paquete>()
    private val info = LongArray(3)
    private var tomados = 0
    @Volatile private var fin = false
    @Volatile private var cancelado = false
    @Volatile private var error: Throwable? = null

    init {
        val fps = if (formato.frameRate > 0) formato.frameRate.roundToInt().coerceAtLeast(1) else 30
        id = abrir(formato.width, formato.height, fps, calidad, topeKbps)
        if (id == 0L) {
            lector.close()
            throw falla(IllegalStateException("x264 no aceptó ${formato.width}×${formato.height}"))
        }
        salida = config.buildUpon().setInitializationData(listOf(cabecera(id, 7)!!, cabecera(id, 8)!!)).build()
        hilo.start()
        lector.setOnImageAvailableListener({ proteger { proximo() } }, Handler(hilo.looper))
    }

    private fun falla(e: Throwable) = ExportException.createForCodec(
        e, ExportException.ERROR_CODE_ENCODING_FAILED, ExportException.CodecInfo(config.toString(), true, false, name),
    )

    // ---------- En el hilo de x264 ----------

    private fun proteger(f: () -> Unit) {
        if (cancelado || error != null) return
        try {
            f()
        } catch (e: Throwable) {
            error = e
            turno.cerrado = true
        }
    }

    private fun proximo(): Boolean {
        val i: Image = lector.acquireNextImage() ?: return false
        i.use {
            turno.tomado()
            tomados++
            val p = it.planes[0]
            sacar(codificar(id, p.buffer, p.rowStride, it.timestamp / 1000, info))
        }
        return true
    }

    private fun sacar(d: ByteArray?) {
        check(info[2] >= 0) { "x264 falló" }
        if (d != null) cola += Paquete(ByteBuffer.wrap(d), info[0], info[1] != 0L)
    }

    private fun terminar() {
        while (proximo()) Unit
        check(tomados == turno.dibujados) { "se perdieron cuadros: $tomados de ${turno.dibujados}" }
        do sacar(codificar(id, null, 0, 0, info)) while (info[2] > 0 && !cancelado)
        fin = true
    }

    // ---------- Lo que usa Media3 ----------

    override fun getConfigurationFormat() = config
    override fun getName() = "x264"
    override fun getInputSurface() = lector.surface
    override fun signalEndOfInputStream() {
        Handler(hilo.looper).post { proteger(::terminar) }
    }

    override fun getInputFormat() = config
    override fun getOutputFormat() = salida
    override fun getOutputBuffer(): ByteBuffer? {
        error?.let { throw falla(it) }
        return cola.peek()?.datos
    }

    override fun getOutputBufferInfo(): MediaCodec.BufferInfo? = cola.peek()?.let {
        MediaCodec.BufferInfo().apply { set(0, it.datos.capacity(), it.us, if (it.clave) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0) }
    }

    override fun releaseOutputBuffer(render: Boolean) {
        cola.poll()
    }

    override fun releaseOutputBuffer(us: Long) = releaseOutputBuffer(false)
    override fun isEnded() = fin && cola.isEmpty()
    override fun maybeDequeueInputBuffer(b: DecoderInputBuffer) = false
    override fun queueInputBuffer(b: DecoderInputBuffer) = throw UnsupportedOperationException()

    override fun release() {
        if (cancelado) return
        cancelado = true
        turno.cerrado = true
        // Se cierra en su propio hilo, cuando termina el cuadro que estaba comprimiendo
        Handler(hilo.looper).post {
            cerrar(id)
            lector.close()
        }
        hilo.quitSafely()
    }

    /** Usa x264 para la imagen y deja el sonido como estaba. */
    class Fabrica(private val resto: Codec.EncoderFactory, private val turno: Turno, private val calidad: Float, private val topeKbps: Int) : Codec.EncoderFactory {
        override fun createForAudioEncoding(f: Format, l: LogSessionId?) = resto.createForAudioEncoding(f, l)
        override fun createForVideoEncoding(f: Format, l: LogSessionId?) = X264(f, turno, calidad, topeKbps)
        override fun audioNeedsEncoding() = resto.audioNeedsEncoding()
        override fun videoNeedsEncoding() = true
    }

    companion object {
        /** La biblioteca solo viene para celulares de 64 bits. */
        val hay = runCatching { System.loadLibrary("x264app") }.isSuccess

        @JvmStatic private external fun abrir(w: Int, h: Int, fps: Int, crf: Float, kbps: Int): Long
        @JvmStatic private external fun cabecera(id: Long, tipo: Int): ByteArray?
        @JvmStatic private external fun codificar(id: Long, rgba: ByteBuffer?, paso: Int, us: Long, info: LongArray): ByteArray?
        @JvmStatic private external fun cerrar(id: Long)
    }
}
