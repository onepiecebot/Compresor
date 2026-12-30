plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// La pantalla es la misma de la web: se copia de la raíz del repositorio al compilar.
// src/main/web reemplaza video.js y store.js, y agrega nativo.js
abstract class CopiarWeb : DefaultTask() {
    @get:InputFiles abstract val raiz: ConfigurableFileCollection
    @get:InputDirectory abstract val propios: DirectoryProperty
    @get:OutputDirectory abstract val salida: DirectoryProperty

    @TaskAction
    fun copiar() {
        val web = salida.get().asFile.resolve("web")
        web.deleteRecursively()
        web.mkdirs()
        raiz.forEach { it.copyTo(web.resolve(it.name)) }
        propios.get().asFile.listFiles()!!.forEach { it.copyTo(web.resolve(it.name), overwrite = true) }
        val index = web.resolve("index.html")
        val antes = "<script type=\"module\" src=\"app.js\">"
        val html = index.readText()
        check(antes in html) { "index.html cambió: no se encontró dónde agregar nativo.js" }
        index.writeText(html.replace(antes, "<script src=\"nativo.js\"></script>\n$antes"))
    }
}
val copiarWeb = tasks.register<CopiarWeb>("copiarWeb") {
    val r = rootDir.parentFile
    raiz.from(listOf("index.html", "app.js", "calc.js", "calidad.js", "icon-192.png", "icon-512.png").map { r.resolve(it) })
    propios.set(file("src/main/web"))
}

android {
    namespace = "com.onepiecebot.compresor"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.onepiecebot.compresor"
        minSdk = 29
        // Con 35 o más, Android corta el trabajo en segundo plano a las 6 horas
        targetSdk = 34
        versionCode = 8
        versionName = "0.7.1"
    }
    // La clave no está en el repositorio. Sin ella, la versión «release» sale sin firmar.
    // Para actualizar sin desinstalar hay que firmar siempre con la misma
    val clave = System.getenv("COMPRESOR_CLAVE")
    signingConfigs {
        if (clave != null) create("propia") {
            storeFile = file(clave)
            storePassword = System.getenv("COMPRESOR_CLAVE_PASS")
            keyAlias = "compresor"
            keyPassword = System.getenv("COMPRESOR_CLAVE_PASS")
        }
    }
    buildTypes { release { signingConfig = signingConfigs.findByName("propia") } }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
androidComponents.onVariants { it.sources.assets?.addGeneratedSourceDirectory(copiarWeb, CopiarWeb::salida) }

dependencies {
    val media3 = "1.11.2"
    implementation("androidx.media3:media3-transformer:$media3")
    implementation("androidx.media3:media3-effect:$media3")
    implementation("androidx.media3:media3-muxer:$media3")
    implementation("androidx.media3:media3-common:$media3")
}
